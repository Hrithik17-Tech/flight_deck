"""Execution, verification, recovery and learning (MP §10-§13, §15). Mixed into Pipeline.

`tick(run)` is one deterministic orchestration step:
  timeouts -> collect results -> verify -> recover failures -> promote ready -> dispatch -> completion
It is safe to call repeatedly (the API server's worker calls it in the background).
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path

from .adapters import adapter_for, inbox
from .contracts import (AgentResult, DecisionKind, FailureCategory, FailureRecord, GapReport, Plan,
                        RequirementSet, TaskContract, TaskState, Verification, VerificationStatus)
from .contracts import (CheckResult, CriterionOutcome, CriterionResult, Decision, DesignHandoff, DesignVersion,
                        TaskType)
from .engine.states import TERMINAL
from .engine.workspace import WorkspaceError, Workspaces
from .llm.service import LLMPending
from .store.db import now
from .verify import VerifyInput, verify

ACTIVE_RUN = {"CONTRACTS_ISSUED", "EXECUTING"}
RENDERED_CHECKS = {"renders_without_errors", "no_network_access", "no_horizontal_overflow", "accessibility_basics",
                   "touch_targets", "states_present"}
INPROCESS_ADAPTERS = {"llm", "design"}                  # run inside POA; the server runs them outside the run lock
RETRYABLE = {FailureCategory.TRANSIENT, FailureCategory.EXECUTION, FailureCategory.VERIFICATION}


def _age_seconds(ts: str) -> float:
    try:
        return (datetime.now(timezone.utc) - datetime.fromisoformat(ts)).total_seconds()
    except ValueError:
        return 0.0


class ExecutionMixin:
    # ----------------------------------------------------------------- helpers
    @property
    def workspaces(self) -> Workspaces:
        return Workspaces(self.home)

    def settings(self, rid: str) -> dict:
        from sqlalchemy import select
        from .store.db import artifacts
        with self.store.engine.connect() as c:
            row = c.execute(select(artifacts.c.data).where(artifacts.c.run_id == rid, artifacts.c.kind == "run_settings")
                            .order_by(artifacts.c.version.desc()).limit(1)).first()
        return dict(row[0]) if row else {}

    def _contract(self, rid: str, key: str, version: int | None = None) -> TaskContract:
        return self.store.get(rid, f"contract:{key}", TaskContract, version=version)

    def failures(self, rid: str) -> list[FailureRecord]:
        """Latest version of every failure record (records are versioned, never edited in place)."""
        latest: dict[str, FailureRecord] = {}
        for f in self.store.get_all(rid, "failure", FailureRecord):
            latest[f.id] = f
        return list(latest.values())

    def _record_failure(self, rid: str, key: str, attempt: int, category: FailureCategory, root: str,
                        detail: str, action: str, status: str) -> FailureRecord:
        n = self.store.next_version(rid, "failure")
        f = FailureRecord(id=f"F-{n:03d}", run_id=rid, task_key=key, attempt=attempt, category=category,
                          root_cause=root[:1000], detail=detail[:4000], action=action, status=status, created_at=now())
        self.store.put(rid, "failure", f)
        return f

    def measured_reliability(self, min_results: int = 3) -> dict[str, float]:
        """Verification pass rate per agent across all runs (MP §7 'historical performance')."""
        seen: dict[str, list[int]] = {}
        for r in self.store.runs():
            for t in self.store.tasks(r["id"]):
                producer = {x.execution_id: x.agent_id
                            for x in self.store.get_all(r["id"], f"result:{t['key']}", AgentResult)}
                for v in self.store.get_all(r["id"], f"verification:{t['key']}", Verification):
                    agent = producer.get(v.execution_id)          # the agent whose work was verified, not the current owner
                    if not agent:
                        continue
                    ok = v.status in (VerificationStatus.VERIFIED, VerificationStatus.VERIFIED_WITH_WARNINGS)
                    seen.setdefault(agent, []).append(int(ok))
        prior = {a.id: a.reliability for a in self.agents}
        k = 5                                             # smoothing: a few results cannot swing routing wildly
        return {a: (sum(x) + k * prior.get(a, 0.5)) / (len(x) + k) for a, x in seen.items() if len(x) >= min_results}

    def _run_cost(self, rid: str) -> float:
        return sum(u["cost_usd"] for u in self.store.llm_usage(rid))

    # ----------------------------------------------------------------- orchestration step
    def tick(self, rid: str, defer: list | None = None, verify_limit: int | None = None) -> dict:
        """`defer`: when given (server mode), slow in-process agent executions are appended to it instead of being
        run here, so the caller can run them outside the run lock. `verify_limit` bounds verifications per tick."""
        status = self.store.run(rid)["status"]
        if status not in ACTIVE_RUN:
            return {"status": status, "skipped": True}
        summary: dict = {}
        try:
            summary["timed_out"] = self._timeouts(rid)
            summary["collected"] = self.collect(rid)
            summary["verified"] = self.verify_pending(rid, verify_limit)
            summary["recovered"] = self.recover(rid)
            self._promote_ready(rid)
            summary["dispatched"] = [str(p) for p in self.dispatch(rid, defer)]
            summary["collected_after_dispatch"] = self.collect(rid)      # inline (llm) agents answer immediately
            summary["status"] = self._completion(rid)
            self._requester_sync(rid)                       # design reviews / blocked tasks become requester questions
        except LLMPending as p:
            self.store.set_run_status(rid, self.store.run(rid)["status"], reason="waiting for model response",
                                      waiting_for=str(p.request_path))
            summary["waiting_for"] = str(p.request_path)
        return summary

    def run_until_idle(self, rid: str, max_steps: int = 40) -> str:
        """Tick until nothing changes (used by CLI and tests; the server ticks in the background)."""
        last = None
        for _ in range(max_steps):
            s = self.tick(rid)
            sig = json.dumps({k: v for k, v in s.items() if k != "status"}, sort_keys=True, default=str)
            if s.get("skipped") or s.get("waiting_for") or sig == last:
                break
            last = sig
        return self.store.run(rid)["status"]

    # ----------------------------------------------------------------- dispatch
    def dispatch_failed(self, rid: str, key: str, attempt: int, detail: str, transient: bool) -> None:
        row = self.store.task(f"{rid}:{key}")
        if row["state"] != TaskState.DISPATCHED.value:
            return
        self.store.transition_task(row["id"], TaskState.FAILED, "orchestrator", f"dispatch failed: {detail}",
                                   {"category": "TRANSIENT" if transient else "EXECUTION"})
        self._record_failure(rid, key, attempt, FailureCategory.TRANSIENT if transient else FailureCategory.EXECUTION,
                             "dispatch failed", detail, "pending recovery", "RECOVERING")

    def recover_interrupted(self) -> list[str]:
        """After a restart nothing is executing in-process: tasks still DISPATCHED to an in-process (llm) agent without
        a result were interrupted. Fail them as TRANSIENT so recovery retries now instead of after the timeout."""
        out = []
        inproc = {a.id for a in self.agents if a.adapter.type in INPROCESS_ADAPTERS}
        for r in self.store.runs():
            if r["status"] not in ACTIVE_RUN:
                continue
            for row in self.store.tasks(r["id"]):
                if row["state"] == TaskState.DISPATCHED.value and row["agent_id"] in inproc and \
                        not (inbox(self.home, r["id"]) / f"{row['key']}.result.json").exists():
                    self.dispatch_failed(r["id"], row["key"], row["attempts"], "interrupted by a server restart", True)
                    out.append(f"{r['id']}:{row['key']}")
        return out

    def _by_priority(self, rid: str, rows: list[dict]) -> list[dict]:
        """Order task rows by the prioritiser sub-agent's score. Ordering only: it never changes which tasks may run,
        and if scoring fails the original order is kept (a prioritiser bug must not stop delivery)."""
        try:
            from .skills.prioritize import prioritize_run
            ranked = self.hub.run("prioritizer", lambda: prioritize_run(self.store, rid), f"poa:dispatch:{rid}")
            rank = {t["key"]: i for i, t in enumerate(ranked)}
        except Exception as e:  # noqa: BLE001
            self.store.log_event(rid, "run", "prioritiser", f"priority scoring failed, using plan order: {e}"[:500])
            return rows
        return sorted(rows, key=lambda r: rank.get(r["key"], len(rank)))

    def dispatch(self, rid: str, defer: list | None = None) -> list[Path]:
        self._expect(rid, ACTIVE_RUN)
        run = self.store.run(rid)
        cfg = self.settings(rid)
        agent_by = {a.id: a for a in self.agents}
        rows = self.store.tasks(rid)
        rows = self._by_priority(rid, rows)     # most valuable READY work first when slots are scarce
        running = sum(1 for t in rows if t["state"] in (TaskState.DISPATCHED.value, TaskState.RUNNING.value))
        limit = int(cfg.get("max_parallel", self.policy.max_parallel))
        cost_cap = float(cfg.get("max_run_cost_usd", self.policy.max_run_cost_usd))
        out: list[Path] = []
        import os
        # serverless hosts run in-process agent work inside the request (maxDuration): one such job per step; the rest
        # stay READY and are dispatched by the next step, which the dashboard triggers
        inline_budget = 1 if os.environ.get("POA_SERVERLESS") == "1" and defer is None else None
        for row in rows:
            if row["state"] not in (TaskState.READY.value, TaskState.RETRYING.value):
                continue
            if running >= limit:
                break
            if cost_cap and self._run_cost(rid) >= cost_cap:
                self.store.log_event(rid, "run", "orchestrator",
                                     f"cost cap ${cost_cap:.2f} reached; dispatch paused (raise max_run_cost_usd to continue)")
                break
            agent = agent_by.get(row["agent_id"])
            adapter = adapter_for(agent, self.llm) if agent else None
            if adapter is None:
                self.store.log_event(rid, f"task:{row['key']}", "orchestrator",
                                     f"no adapter for agent {row['agent_id']}; task left {row['state']}")
                continue
            if inline_budget is not None and agent.adapter.type in INPROCESS_ADAPTERS:
                if inline_budget == 0:
                    continue                                   # next step
                inline_budget -= 1
            attempt = row["attempts"] + 1
            contract = self._contract(rid, row["key"], row["contract_version"])
            try:
                if agent.execution_mode == "read_only":
                    # read-only agents (e.g. the design agent) never write: no git worktree (none exists on serverless
                    # hosts); they read the project folder itself, if there is one
                    ws, base_ref = run["project_root"] or "", ""
                else:
                    self.workspaces.ensure_base(rid, run["project_root"])
                    ws, base_ref = self.workspaces.create_attempt(rid, row["key"], attempt)
            except WorkspaceError as e:
                self.store.log_event(rid, f"task:{row['key']}", "orchestrator", f"workspace error: {e}")
                continue
            contract = contract.model_copy(update={"workspace": str(ws), "base_ref": base_ref, "attempt": attempt,
                                                   "verification_command": cfg.get("test_command", "")})
            try:
                contract = self._with_design_context(rid, row["key"], contract)
            except self.Error as e:                      # approval no longer matches the design: never build it
                self.store.log_event(rid, f"task:{row['key']}", "orchestrator", f"not dispatched: {e}")
                continue
            from .pipeline import contract_hash
            contract.content_hash = contract_hash(contract)
            if not self._contract(rid, row["key"], row["contract_version"]).workspace:
                self.store.replace(rid, f"contract:{row['key']}", row["contract_version"], contract)   # never sent: finalise in place
            else:
                contract.version = self.store.next_version(rid, f"contract:{row['key']}")
                contract.contract_id = f"{contract.task_id}@v{contract.version}"
                contract.content_hash = contract_hash(contract)
                self.store.put(rid, f"contract:{row['key']}", contract)
            if row["state"] == TaskState.READY.value or row["state"] == TaskState.RETRYING.value:
                self.store.transition_task(row["id"], TaskState.DISPATCHED, "orchestrator",
                                           f"attempt {attempt} to {agent.id} via {agent.adapter.type}",
                                           {"workspace": str(ws), "contract_version": contract.version},
                                           attempts=attempt, contract_version=contract.version)
            running += 1
            if defer is not None and agent.adapter.type in INPROCESS_ADAPTERS:
                defer.append((row["key"], attempt, contract, agent))       # run outside the lock by the caller
                out.append(inbox(self.home, rid) / f"{row['key']}.contract.json")
                continue
            res = adapter.dispatch(contract, agent, self.home)
            self.store.log_event(rid, f"task:{row['key']}", agent.id, res.detail)
            if not res.accepted:
                self.dispatch_failed(rid, row["key"], attempt, res.detail, res.transient)
                continue
            out.append(inbox(self.home, rid) / f"{row['key']}.contract.json")
        if out and self.store.run(rid)["status"] != "EXECUTING":
            self.store.set_run_status(rid, "EXECUTING", reason=f"{len(out)} task(s) dispatched")
        return out

    # ----------------------------------------------------------------- results
    def collect(self, rid: str) -> list[str]:
        d = inbox(self.home, rid)
        done: list[str] = []
        for row in self.store.tasks(rid):
            if row["state"] != TaskState.DISPATCHED.value:
                continue
            p = d / f"{row['key']}.result.json"
            parked = self._latest_dict(rid, f"inbox:{row['key']}")      # callbacks on hosts without a shared disk
            if parked and parked.get("result") and not p.exists():
                p.write_text(json.dumps(parked["result"]), encoding="utf-8")
                self.store.put(rid, f"inbox:{row['key']}", {"result": None})
            if not p.exists():
                continue
            stamp = datetime.now().strftime("%Y%m%d%H%M%S")
            try:
                result = AgentResult.model_validate_json(p.read_text(encoding="utf-8"))
            except ValueError as e:
                self.store.log_event(rid, f"task:{row['key']}", "orchestrator", f"invalid agent result rejected: {str(e)[:500]}")
                p.replace(p.with_name(f"{row['key']}.result.rejected-{stamp}.json"))
                continue
            if (result.request_id and result.request_id != rid) or (result.task_key and result.task_key != row["key"]):
                self.store.log_event(rid, f"task:{row['key']}", "orchestrator",
                                     f"result names request {result.request_id or '-'} / task {result.task_key or '-'}, "
                                     f"not {rid} / {row['key']} (C1 mismatch); rejected")
                p.replace(p.with_name(f"{row['key']}.result.rejected-{stamp}.json"))
                continue
            if result.task_id != row["id"] or result.contract_version != row["contract_version"]:
                self.store.log_event(rid, f"task:{row['key']}", "orchestrator",
                                     f"result for {result.task_id}@v{result.contract_version} does not match the dispatched "
                                     f"contract v{row['contract_version']}; rejected")
                p.replace(p.with_name(f"{row['key']}.result.rejected-{stamp}.json"))
                continue
            p.replace(p.with_name(f"{row['key']}.result.v{row['contract_version']}.json"))
            self.store.put(rid, f"result:{row['key']}", result)
            self.store.transition_task(row["id"], TaskState.RUNNING, result.agent_id, "result received")
            # remote agents may return a unified diff instead of working in the shared workspace
            contract = self._contract(rid, row["key"], row["contract_version"])
            patch = next((e.content for e in result.evidence if e.kind == "diff"), "")
            if patch and contract.workspace:
                try:
                    if not self.workspaces.diff(Path(contract.workspace), contract.base_ref).files:
                        self.workspaces.apply_patch(Path(contract.workspace), patch)
                except WorkspaceError as e:
                    self.store.log_event(rid, f"task:{row['key']}", "orchestrator", f"agent patch not applied: {e}")
            if result.status.value in ("SUCCESS", "PARTIAL_SUCCESS"):
                self.store.transition_task(row["id"], TaskState.COMPLETED, result.agent_id,
                                           f"agent reports {result.status.value}")
                self.store.transition_task(row["id"], TaskState.VERIFICATION_PENDING, "orchestrator",
                                           "agent claims are not trusted until independently verified")
            else:
                cat = FailureCategory.BLOCKED if result.status.value == "BLOCKED" else FailureCategory.EXECUTION
                hint = result.failure_category.upper()
                if hint in ("SPECIFICATION", "PLANNING", "TRANSIENT"):
                    cat = FailureCategory(hint)
                reason = "; ".join(result.blockers or result.errors or [result.summary])
                self.store.transition_task(row["id"], TaskState.FAILED, result.agent_id, reason[:500],
                                           {"category": cat.value})
                self._record_failure(rid, row["key"], row["attempts"], cat, reason, result.detailed_result,
                                     "pending recovery", "RECOVERING")
                if contract.design_handoff and self._is_design_deviation(result):
                    self._design_deviation(rid, row, contract, result, reason)
            done.append(row["key"])
        return done

    # ----------------------------------------------------------------- verification
    def verify_pending(self, rid: str, limit: int | None = None) -> dict[str, str]:
        cfg = self.settings(rid)
        out: dict[str, str] = {}
        for row in self.store.tasks(rid):
            if row["state"] != TaskState.VERIFICATION_PENDING.value:
                continue
            if limit is not None and len(out) >= limit:
                break
            existing = self.store.get(rid, f"verification:{row['key']}", Verification)
            if existing and existing.contract_version == row["contract_version"] \
                    and existing.status == VerificationStatus.NOT_VERIFIABLE:
                continue                                               # waiting for a human decision
            contract = self._contract(rid, row["key"], row["contract_version"])
            result = self.store.get(rid, f"result:{row['key']}", AgentResult)
            if contract.type == TaskType.UI_DESIGN:                # a design is "verified" only by a human approving it
                v = self._verify_design(rid, row["key"], contract, result)
            else:
                ws = Path(contract.workspace)
                diff = self.workspaces.diff(ws, contract.base_ref)
                v, _ = verify(VerifyInput(contract=contract, result=result, workspace=ws, diff=diff,
                                          test_command=cfg.get("test_command", "")), self.llm, rid)
                if contract.design_handoff:                  # UX §12: does the build match the approved design?
                    from .design_compliance import apply_design_compliance
                    v = apply_design_compliance(v, contract, ws, diff, self.policy.design_preview_checks == "required")
            self.store.put(rid, f"verification:{row['key']}", v)
            out[row["key"]] = v.status.value
            evidence = {"verification": v.status.value, "failed_checks": [c.name for c in v.checks if not c.passed]}
            if v.status in (VerificationStatus.VERIFIED, VerificationStatus.VERIFIED_WITH_WARNINGS):
                self._accept(rid, row, contract, v, "verifier", f"independently {v.status.value}", evidence)
            elif v.status == VerificationStatus.NOT_VERIFIABLE:
                self.store.log_event(rid, f"task:{row['key']}", "verifier",
                                     "not verifiable automatically; awaiting human verification", evidence)
            else:
                failed = [c for c in v.criteria if c.outcome.value != "MET"]
                reason = "; ".join([*(f"{c.criterion_id} {c.outcome.value}: {c.evidence}" for c in failed),
                                    *v.warnings[:5]])[:1500]
                self.store.transition_task(row["id"], TaskState.FAILED, "verifier", f"{v.status.value}: {reason[:400]}",
                                           {**evidence, "category": "VERIFICATION"})
                self._record_failure(rid, row["key"], row["attempts"], FailureCategory.VERIFICATION,
                                     f"{v.status.value}", reason, "pending recovery", "RECOVERING")
        return out

    # ----------------------------------------------------------------- UI/UX design versions
    def _verify_design(self, rid: str, key: str, contract: TaskContract, result: AgentResult | None) -> Verification:
        """Store the design version the agent produced (immutable, numbered V1, V2, ...) and decide whether it goes
        to a human: blocking preview checks failed -> FAILED_VERIFICATION (retried with the failures as feedback);
        otherwise NOT_VERIFIABLE = awaiting the human's approval of this exact version."""
        ev = next((e for e in (result.evidence if result else []) if e.kind == "design_version"), None)
        base = dict(task_id=contract.task_id, contract_version=contract.version,
                    execution_id=result.execution_id if result else "", verifier="design-review")
        if ev is None:
            return Verification(**base, status=VerificationStatus.FAILED_VERIFICATION,
                                checks=[CheckResult(level=1, name="design_package", passed=False,
                                                    detail="the design agent returned no design version")],
                                criteria=[], missing_evidence=["design_version"], warnings=[])
        dv = DesignVersion.model_validate_json(ev.content)
        dv.version = self.store.next_version(rid, f"design:{key}")
        enforce = self.policy.design_preview_checks == "required"
        failing = dv.blocking_failures
        dv.status = "CHECKS_FAILED" if failing and enforce else "IN_REVIEW"
        self.store.put(rid, f"design:{key}", dv)
        for w, rel in dv.screenshots.items():             # keep the rendered images (scratch disk may vanish)
            f = self.home / rel
            if f.is_file():
                from .requesters.packager import store_image
                store_image(self, rid, key, dv.version, int(w), f.read_bytes())
        if dv.status == "IN_REVIEW":                       # the base of the next iteration
            from .design import design_dir
            (design_dir(self.home, rid, key) / "current.json").write_text(dv.model_dump_json(), encoding="utf-8")
        checks = [CheckResult(level=2 if c.name in RENDERED_CHECKS else 1, name=c.name,
                              passed=c.status in ("PASS", "WARN", "NOT_TESTED") or not c.blocking,
                              detail=f"{c.status}: {c.detail}") for c in dv.checks]
        criteria = [CriterionResult(criterion_id=a.id, outcome=CriterionOutcome.NOT_TESTED,
                                    evidence=f"decided by the human review of design v{dv.version}")
                    for a in contract.acceptance_criteria]
        warns = [f"{c.name}: {c.detail}" for c in dv.checks if c.status in ("WARN", "NOT_TESTED")]
        warns += [i.message for i in dv.issues]
        if failing and enforce:                           # the reason is the failed checks, not the review criteria
            return Verification(**base, status=VerificationStatus.FAILED_VERIFICATION, checks=checks, criteria=[],
                                missing_evidence=[], warnings=[f"{c.name}: {c.detail}" for c in failing] + warns)
        self.store.log_event(rid, f"task:{key}", "design-review", f"design v{dv.version} ready for review",
                             {"preview_sha256": dv.preview_sha256})
        return Verification(**base, status=VerificationStatus.NOT_VERIFIABLE, checks=checks, criteria=criteria,
                            missing_evidence=[], warnings=warns)

    def _requester_sync(self, rid: str) -> None:
        if not self.settings(rid).get("requester_api"):
            return
        try:
            from .requesters.liaison import sync
            sync(self, rid)
        except Exception as e:  # never let the requester channel break orchestration
            self.store.log_event(rid, "requester", "liaison", f"sync failed: {type(e).__name__}: {str(e)[:300]}")

    def design_versions(self, rid: str, key: str) -> list[DesignVersion]:
        return self.store.get_all(rid, f"design:{key}", DesignVersion)

    def approved_design(self, rid: str, key: str):
        """(DesignVersion, Decision) for the version a human approved (latest approval wins), or None."""
        approvals = [d for d in self.store.get_all(rid, "decision", Decision)
                     if d.kind == DecisionKind.APPROVED and d.subject.startswith(f"design:{key}@v")]
        if not approvals:
            return None
        n = int(approvals[-1].subject.rsplit("@v", 1)[1])
        dv = next((x for x in self.design_versions(rid, key) if x.version == n), None)
        return (dv, approvals[-1]) if dv else None

    def _accept(self, rid: str, row: dict, contract: TaskContract, v: Verification, actor: str, reason: str,
                evidence: dict) -> None:
        try:
            if contract.execution_mode == "read_only":          # nothing was written: nothing to commit or merge
                head = ""
            else:
                ws = Path(contract.workspace)
                self.workspaces.commit_attempt(ws, f"{row['key']} attempt {row['attempts']}: {contract.title}")
                head = self.workspaces.merge(rid, row["key"], row["attempts"], f"POA: {row['key']} verified ({v.status.value})")
        except WorkspaceError as e:
            self.store.transition_task(row["id"], TaskState.FAILED, "orchestrator", str(e)[:400], {"category": "EXECUTION"})
            self._record_failure(rid, row["key"], row["attempts"], FailureCategory.EXECUTION, "integration failed",
                                 str(e), "pending recovery", "RECOVERING")
            return
        self.store.transition_task(row["id"], TaskState.VERIFIED, actor, reason, {**evidence, "integrated_at": head})
        self._learn_from_verified(rid, row, contract, v)

    # ----------------------------------------------------------------- recovery (MP §13)
    def recover(self, rid: str) -> dict[str, str]:
        out: dict[str, str] = {}
        failures = self.failures(rid)
        for row in self.store.tasks(rid):
            if row["state"] != TaskState.FAILED.value:
                continue
            open_f = [f for f in failures if f.task_key == row["key"] and f.status == "RECOVERING"]
            f = open_f[-1] if open_f else None
            category = f.category if f else FailureCategory.EXECUTION
            contract = self._contract(rid, row["key"], row["contract_version"])
            max_attempts = contract.retry_policy.max_attempts
            if category in RETRYABLE and row["attempts"] < max_attempts:
                feedback = self._feedback(rid, row["key"], f)
                nxt = contract.model_copy(update={"previous_attempts": [*contract.previous_attempts, feedback],
                                                  "workspace": "", "base_ref": ""})
                nxt.version = self.store.next_version(rid, f"contract:{row['key']}")
                nxt.contract_id = f"{nxt.task_id}@v{nxt.version}"
                from .pipeline import contract_hash
                nxt.content_hash = contract_hash(nxt)
                self.store.put(rid, f"contract:{row['key']}", nxt)
                self.store.transition_task(row["id"], TaskState.RETRYING, "recovery",
                                           f"{category.value}: retry {row['attempts'] + 1}/{max_attempts} with feedback",
                                           {"failure": f.id if f else ""}, contract_version=nxt.version)
                action = f"retry {row['attempts'] + 1}/{max_attempts} with contract v{nxt.version} (feedback attached)"
                out[row["key"]] = "RETRYING"
            else:
                why = {FailureCategory.SPECIFICATION: "requirement unclear: clarify the requirement, then retry the task",
                       FailureCategory.PLANNING: "plan is wrong for this task: reject/replan or cancel the task",
                       FailureCategory.BLOCKED: "agent is blocked: resolve the blocker, then retry the task"}.get(
                    category, f"retry budget exhausted ({row['attempts']}/{max_attempts}): decide to retry, reassign or cancel")
                self.store.transition_task(row["id"], TaskState.BLOCKED, "recovery", why, {"category": category.value})
                action = f"escalated to a human: {why}"
                out[row["key"]] = "ESCALATED"
            if f:
                self.store.put(rid, "failure", f.model_copy(update={"action": action,
                                                                     "status": "ESCALATED" if out[row["key"]] == "ESCALATED" else "RECOVERING"}))
        return out

    def _feedback(self, rid: str, key: str, f: FailureRecord | None) -> str:
        v = self.store.get(rid, f"verification:{key}", Verification)
        parts = [f"Attempt failed ({f.category.value if f else 'unknown'}): {f.root_cause if f else ''}"]
        if f and f.detail:
            parts.append(f"Details: {f.detail[:1500]}")
        if v:
            parts += [f"Failed check {c.name}: {c.detail[:300]}" for c in v.checks if not c.passed]
            parts += [f"Criterion {c.criterion_id} {c.outcome.value}: {c.evidence[:300]}" for c in v.criteria
                      if c.outcome.value != "MET"]
        return "\n".join(parts)[:4000]

    # ----------------------------------------------------------------- human actions on tasks
    def retry_task(self, rid: str, key: str, actor: str, reason: str) -> None:
        row = self.store.task(f"{rid}:{key}")
        if row["state"] != TaskState.BLOCKED.value:
            raise self.Error(f"{key} is {row['state']}; only BLOCKED tasks can be retried manually")
        contract = self._contract(rid, key, row["contract_version"])
        nxt = contract.model_copy(update={"previous_attempts": [*contract.previous_attempts, f"Human retry by {actor}: {reason}"],
                                          "workspace": "", "base_ref": "",
                                          "retry_policy": contract.retry_policy.model_copy(
                                              update={"max_attempts": row["attempts"] + 1})})
        nxt.version = self.store.next_version(rid, f"contract:{key}")
        nxt.contract_id = f"{nxt.task_id}@v{nxt.version}"
        from .pipeline import contract_hash
        nxt.content_hash = contract_hash(nxt)
        self.store.put(rid, f"contract:{key}", nxt)
        self._decide(rid, f"task:{key}", DecisionKind.RETRIED, actor, f"manual retry: {reason}")
        self.store.transition_task(row["id"], TaskState.READY, actor, f"manual retry: {reason}", contract_version=nxt.version)
        if self.store.run(rid)["status"] == "NEEDS_ATTENTION":
            self.store.set_run_status(rid, "EXECUTING", actor=actor, reason=f"{key} retried")

    def reopen_task(self, rid: str, key: str, actor: str, feedback: str) -> None:
        """A person (e.g. a pull-request reviewer) asks for changes to work POA verified or is verifying. The task goes
        back to its agent with the feedback in a new contract version; it is not counted against the retry budget."""
        row = self.store.task(f"{rid}:{key}")
        if row["state"] == TaskState.VERIFICATION_PENDING.value:
            self.store.transition_task(row["id"], TaskState.FAILED, actor, f"changes requested: {feedback[:400]}",
                                       {"category": FailureCategory.EXECUTION.value})
            contract = self._contract(rid, key, row["contract_version"])
            if row["attempts"] >= contract.retry_policy.max_attempts:     # a human asked: allow one more attempt
                nxt = contract.model_copy(update={"retry_policy": contract.retry_policy.model_copy(
                    update={"max_attempts": row["attempts"] + 1})})
                self.store.replace(rid, f"contract:{key}", row["contract_version"], nxt)
            self._record_failure(rid, key, row["attempts"], FailureCategory.EXECUTION, "changes requested by a reviewer",
                                 feedback, "pending recovery", "RECOVERING")
            return
        if row["state"] != TaskState.VERIFIED.value:
            raise self.Error(f"{key} is {row['state']}; only verified tasks or tasks being verified can be reopened")
        contract = self._contract(rid, key, row["contract_version"])
        nxt = contract.model_copy(update={"previous_attempts": [*contract.previous_attempts, feedback],
                                          "workspace": "", "base_ref": "",
                                          "retry_policy": contract.retry_policy.model_copy(
                                              update={"max_attempts": row["attempts"] + 1})})
        nxt.version = self.store.next_version(rid, f"contract:{key}")
        nxt.contract_id = f"{nxt.task_id}@v{nxt.version}"
        from .pipeline import contract_hash
        nxt.content_hash = contract_hash(nxt)
        self.store.put(rid, f"contract:{key}", nxt)
        self.store.transition_task(row["id"], TaskState.RETRYING, actor, f"reopened: {feedback[:400]}",
                                   contract_version=nxt.version)
        if self.store.run(rid)["status"] in ("COMPLETED", "COMPLETED_WITH_ISSUES", "NEEDS_ATTENTION"):
            self.store.set_run_status(rid, "EXECUTING", actor=actor, reason=f"{key} reopened: changes requested")

    def reassign_task(self, rid: str, key: str, agent_id: str, actor: str, reason: str) -> None:
        """Human routing override (MP §7): new contract version for another capable agent."""
        from .planning.registry import missing_capabilities
        row = self.store.task(f"{rid}:{key}")
        agent = next((a for a in self.agents if a.id == agent_id), None)
        if agent is None or not agent.available:
            raise self.Error(f"agent {agent_id} is not registered or not available")
        contract = self._contract(rid, key, row["contract_version"])
        if contract.type not in agent.supported_task_types or missing_capabilities(agent, contract.required_capabilities):
            raise self.Error(f"{agent_id} cannot perform {contract.type.value} with {contract.required_capabilities}")
        movable = {TaskState.PLANNED.value, TaskState.APPROVED.value, TaskState.READY.value, TaskState.BLOCKED.value,
                   TaskState.DISPATCHED.value}
        if row["state"] not in movable:
            raise self.Error(f"{key} is {row['state']}; only tasks that are not running or finished can be reassigned")
        nxt = contract.model_copy(update={"assigned_agent": agent_id, "permissions": agent.permissions,
                                          "execution_mode": agent.execution_mode, "workspace": "", "base_ref": ""})
        nxt.version = self.store.next_version(rid, f"contract:{key}")
        nxt.contract_id = f"{nxt.task_id}@v{nxt.version}"
        from .pipeline import contract_hash
        nxt.content_hash = contract_hash(nxt)
        self.store.put(rid, f"contract:{key}", nxt)
        self._decide(rid, f"task:{key}", DecisionKind.REASSIGNED, actor, f"reassigned {row['agent_id']} -> {agent_id}: {reason}")
        upd = {"agent_id": agent_id, "contract_version": nxt.version}
        if row["state"] == TaskState.DISPATCHED.value:          # withdraw the open hand-off, then retry with the new agent
            stale = inbox(self.home, rid) / f"{key}.contract.json"
            if stale.exists():
                stale.replace(stale.with_name(f"{key}.contract.withdrawn-v{row['contract_version']}.json"))
            self.store.transition_task(row["id"], TaskState.FAILED, actor, f"withdrawn from {row['agent_id']}: reassigned",
                                       {"category": "PLANNING"})
            self.store.transition_task(row["id"], TaskState.RETRYING, actor, f"reassigned to {agent_id}", **upd)
        elif row["state"] == TaskState.BLOCKED.value:
            self.store.transition_task(row["id"], TaskState.READY, actor, f"reassigned to {agent_id}", **upd)
        else:
            from sqlalchemy import update as _u
            from .store.db import tasks as _t
            with self.store.engine.begin() as c:
                c.execute(_u(_t).where(_t.c.id == row["id"]).values(**upd))
            self.store.log_event(rid, f"task:{key}", actor, f"reassigned to {agent_id}: {reason}")
        if self.store.run(rid)["status"] == "NEEDS_ATTENTION":
            self.store.set_run_status(rid, "EXECUTING", actor=actor, reason=f"{key} reassigned")

    def cancel_task(self, rid: str, key: str, actor: str, reason: str) -> None:
        row = self.store.task(f"{rid}:{key}")
        self._decide(rid, f"task:{key}", DecisionKind.CANCELLED, actor, f"cancelled: {reason}")
        self.store.transition_task(row["id"], TaskState.CANCELLED, actor, reason)
        self._close_failures(rid, {key}, f"task cancelled by {actor}")
        plan = self.store.get(rid, "plan", Plan)
        for t in plan.draft.tasks:                                   # dependents can never run now
            if key in t.depends_on:
                dep = self.store.task(f"{rid}:{t.key}")
                if dep["state"] in (TaskState.PLANNED.value, TaskState.APPROVED.value, TaskState.READY.value):
                    self.store.transition_task(dep["id"], TaskState.BLOCKED, "orchestrator",
                                               f"dependency {key} was cancelled")
        if self.store.run(rid)["status"] == "NEEDS_ATTENTION":
            self.store.set_run_status(rid, "EXECUTING", actor=actor, reason=f"{key} cancelled")
        self._completion(rid)                                        # the run may be finished now

    def cancel_run(self, rid: str, actor: str, reason: str) -> None:
        """Stop a run (MP §10 cancellation): every unfinished task is cancelled or superseded, open hand-offs are
        withdrawn, and the run ends CANCELLED. Verified work stays recorded (and merged in the run workspace)."""
        if not reason.strip():
            raise self.Error("a reason is required to cancel a run")
        status = self.store.run(rid)["status"]
        if status in ("CANCELLED", "COMPLETED", "COMPLETED_WITH_ISSUES"):
            raise self.Error(f"run {rid} is already {status}")
        self._decide(rid, "run", DecisionKind.CANCELLED, actor, f"run cancelled: {reason}")
        from .engine.states import TRANSITIONS
        for row in self.store.tasks(rid):
            st = TaskState(row["state"])
            if st in TERMINAL:
                continue
            if row["state"] == TaskState.DISPATCHED.value:
                stale = inbox(self.home, rid) / f"{row['key']}.contract.json"
                if stale.exists():
                    stale.replace(stale.with_name(f"{row['key']}.contract.withdrawn-v{row['contract_version']}.json"))
            if st == TaskState.COMPLETED:
                self.store.transition_task(row["id"], TaskState.VERIFICATION_PENDING, actor, "run cancelled")
                st = TaskState.VERIFICATION_PENDING
            if st == TaskState.VERIFICATION_PENDING:
                self.store.transition_task(row["id"], TaskState.FAILED, actor, "run cancelled")
                st = TaskState.FAILED
            target = TaskState.CANCELLED if TaskState.CANCELLED in TRANSITIONS[st] else TaskState.SUPERSEDED
            self.store.transition_task(row["id"], target, actor, f"run cancelled: {reason}")
        self._close_failures(rid, None, f"run cancelled by {actor}")
        self.store.set_run_status(rid, "CANCELLED", actor=actor, reason=reason)
        flow = getattr(self, "flow", None)
        if flow is not None and self.settings(rid).get("flow") == "team":
            flow.settle_cancelled(rid)       # at once: locks, queued messages, open incidents, cancel commands

    def _close_failures(self, rid: str, keys: set[str] | None, why: str) -> None:
        """Failures of work that will never run again are no longer 'open' (a new version, status CLOSED)."""
        for f in self.failures(rid):
            if f.status in ("RECOVERING", "ESCALATED") and (keys is None or f.task_key in keys):
                self.store.put(rid, "failure", f.model_copy(update={"status": "CLOSED", "resolved_at": now(),
                                                                     "action": f"{f.action}; closed: {why}"[:1000]}))

    def accept_task(self, rid: str, key: str, actor: str, reason: str) -> None:
        """Human verification for a task that cannot be verified automatically (NOT_VERIFIABLE)."""
        row = self.store.task(f"{rid}:{key}")
        v = self.store.get(rid, f"verification:{key}", Verification)
        if row["state"] != TaskState.VERIFICATION_PENDING.value or not v or v.status != VerificationStatus.NOT_VERIFIABLE:
            raise self.Error(f"{key} is not awaiting human verification")
        if not reason.strip():
            raise self.Error("a reason is required")
        contract = self._contract(rid, key, row["contract_version"])
        if contract.type == TaskType.UI_DESIGN:            # approval is bound to one exact design version
            versions = self.design_versions(rid, key)
            dv = versions[-1] if versions else None
            if dv is None or dv.status != "IN_REVIEW":
                raise self.Error(f"{key} has no design version awaiting review")
            self._decide(rid, f"design:{key}@v{dv.version}", DecisionKind.APPROVED, actor,
                         f"{reason} | preview sha256 {dv.preview_sha256} | spec sha256 {dv.spec_sha256}")
            self._learn_design(rid, dv, actor)
            release_after_accept = key
        else:
            release_after_accept = None
        self._decide(rid, f"task:{key}", DecisionKind.APPROVED, actor, f"human verification: {reason}")
        self._accept(rid, row, contract, v, actor, f"verified by {actor}: {reason}", {"verification": "HUMAN"})
        if release_after_accept:
            self._release_design_waiters(rid, release_after_accept, actor)

    SCOPES = {"auto": "", "POLISH": "minor polish only (spacing, typography, alignment, colour, buttons, icons)",
              "COMPONENT": "change the named component(s) only", "WORKFLOW": "change the user journey / interactions",
              "REDESIGN": "complete redesign of this feature (the requirement itself is unchanged)"}

    def _design_under_review(self, rid: str, key: str):
        row = self.store.task(f"{rid}:{key}")
        contract = self._contract(rid, key, row["contract_version"])
        v = self.store.get(rid, f"verification:{key}", Verification)
        versions = self.design_versions(rid, key)
        if contract.type != TaskType.UI_DESIGN or row["state"] != TaskState.VERIFICATION_PENDING.value or not versions \
                or versions[-1].status != "IN_REVIEW" or not v or v.status != VerificationStatus.NOT_VERIFIABLE:
            raise self.Error(f"{key} has no design version awaiting review")
        return row, contract, versions

    def request_design_changes(self, rid: str, key: str, feedback: str, actor: str, scope: str = "auto",
                               regions: list[str] | None = None) -> int:
        """The human asks for a new version. Not a failure: the task goes back to the design agent with the feedback,
        the previous version and its locked decisions. Returns the version number the feedback applies to."""
        if not feedback.strip():
            raise self.Error("describe the change you want")
        if scope not in self.SCOPES:
            raise self.Error(f"scope must be one of {sorted(self.SCOPES)}")
        row, contract, versions = self._design_under_review(rid, key)
        dv = versions[-1]
        if len(versions) >= self.policy.design_max_iterations:
            raise self.Error(f"{key} reached {self.policy.design_max_iterations} design versions; approve one, reject the "
                             "design, or raise [design] max_iterations")
        note = (f"Design feedback on v{dv.version} from {actor}"
                + (f" (scope {scope}: {self.SCOPES[scope]})" if scope != "auto" else "")
                + (f" (only change: {', '.join(regions)})" if regions else "") + f": {feedback.strip()}")
        self._decide(rid, f"design:{key}@v{dv.version}", DecisionKind.CHANGES_REQUESTED, actor, note)
        nxt = contract.model_copy(update={"previous_attempts": [*contract.previous_attempts, note],
                                          "workspace": "", "base_ref": ""})
        nxt.version = self.store.next_version(rid, f"contract:{key}")
        nxt.contract_id = f"{nxt.task_id}@v{nxt.version}"
        from .pipeline import contract_hash
        nxt.content_hash = contract_hash(nxt)
        self.store.put(rid, f"contract:{key}", nxt)
        self.store.transition_task(row["id"], TaskState.RETRYING, actor, f"design changes requested on v{dv.version}",
                                   {"design_iteration": len(versions) + 1}, contract_version=nxt.version)
        return dv.version

    def reject_design(self, rid: str, key: str, actor: str, reason: str) -> None:
        """Reject the design outright: the task is cancelled and the UI work that depends on it is blocked."""
        if not reason.strip():
            raise self.Error("a reason is required to reject a design")
        _, _, versions = self._design_under_review(rid, key)
        self._decide(rid, f"design:{key}@v{versions[-1].version}", DecisionKind.REJECTED, actor, reason)
        self.cancel_task(rid, key, actor, f"design rejected: {reason}")

    # ----------------------------------------------------------------- design handoff (P7) and deviations
    def _design_ancestor(self, rid: str, key: str) -> str | None:
        """The UI_DESIGN task this UI task builds on (an ancestor in the plan sharing a requirement)."""
        from .planning.design import _ancestors, ui_tasks
        plan = self.store.get(rid, "plan", Plan)
        if not plan:
            return None
        by = {t.key: t for t in plan.draft.tasks}
        if key not in {t.key for t in ui_tasks(plan.draft)}:
            return None
        mine = set(by[key].requirement_keys)
        cands = [a for a in _ancestors(plan.draft, key) if a in by and by[a].type == TaskType.UI_DESIGN
                 and set(by[a].requirement_keys) & mine]
        return sorted(cands)[0] if cands else None

    def _with_design_context(self, rid: str, key: str, contract: TaskContract) -> TaskContract:
        """At dispatch: UI tasks get the approved design handoff (+ a compliance criterion); design tasks get the
        project's earlier approved design decisions. Raises when an approval does not match the stored version."""
        from .contracts import PlannedCriterion, VerificationMethod
        if contract.type == TaskType.UI_DESIGN:
            # the version an iteration builds on comes from the store (local disk is scratch space on serverless hosts)
            from .design import design_dir
            base = [v for v in self.design_versions(rid, key) if v.status == "IN_REVIEW"]
            current = design_dir(self.home, rid, key) / "current.json"
            if base:
                current.write_text(base[-1].model_dump_json(), encoding="utf-8")
            elif current.exists():
                current.unlink()
            known = [k for k in self.knowledge.list(self.store.run(rid)["project_id"], kind="design_decision")
                     if k["status"] == "ACTIVE" and k["provenance"] == "USER_CONFIRMED"
                     and not k["source"].startswith(f"{rid}:")][-10:]          # the project's design language so far
            extra = [f"Earlier approved design decision (user-confirmed, keep consistent): {k['statement']}" for k in known[:10]]
            return contract.model_copy(update={"constraints": list(dict.fromkeys([*contract.constraints, *extra]))})
        dkey = self._design_ancestor(rid, key)
        if not dkey:
            return contract
        found = self.approved_design(rid, dkey)
        if not found:
            raise self.Error(f"{key} depends on design {dkey}, which has no approved version")
        dv, decision = found
        if dv.preview_sha256 not in decision.reason or dv.spec_sha256 not in decision.reason:
            raise self.Error(f"approval of design {dkey} v{dv.version} does not match the stored version (hash mismatch)")
        o = dv.output
        handoff = DesignHandoff(
            design_task=dkey, version=dv.version, preview_sha256=dv.preview_sha256, spec_sha256=dv.spec_sha256,
            approved_by=decision.actor, approved_at=decision.created_at, approval_note=decision.reason.split(" | ")[0],
            preview_ref=f"/api/runs/{rid}/designs/{dkey}/v{dv.version}/preview", objective=o.summary.objective,
            requirement_keys=contract.parent_requirement_keys, user_workflow=o.summary.user_workflow,
            key_decisions=o.summary.key_decisions, locked_decisions=o.locked_decisions, layout_regions=o.layout_regions,
            responsive_behavior=o.responsive_behavior, components=o.components, interactions=o.interactions,
            states=o.states, tokens_used=o.tokens_used, new_tokens=o.new_tokens, approved_dependencies=o.dependencies,
            accessibility=o.accessibility, limitations=o.limitations, preview_excerpt=o.preview_html[:40_000],
            instructions=[
                f"The approved design {dkey} v{dv.version} is the source of truth: implement it; do not redesign it.",
                "Reuse/extend the components exactly as decided (existing_ref gives the code); do not duplicate them.",
                "Use the existing tokens and the listed new_tokens; add no dependency that is not in approved_dependencies.",
                "Implement every listed state and the responsive behaviour; keep existing functionality working.",
                "The preview's simulated data is not real: wire the real data sources named in the contract.",
                "If the design cannot be implemented as approved (technical limit, architecture conflict, material issue): "
                "do not improvise. Return status BLOCKED with failure_category SPECIFICATION and put what cannot be "
                "built, why, and the smallest design change that would work in `blockers` (or an evidence item of kind "
                "\"design_deviation\"). POA sends it back to the design agent and the user approves a revised design."])
        tac = PlannedCriterion(id="TAC-DESIGN", verification_method=VerificationMethod.INSPECTION, covers=[],
                               statement=f"The UI implements approved design {dkey} v{dv.version}: its layout regions, "
                                         "component decisions (reuse/extend/new), states and responsive behaviour, using the "
                                         "existing tokens, with no unapproved visual or dependency changes")
        criteria = [c for c in contract.acceptance_criteria if c.id != "TAC-DESIGN"] + [tac]
        return contract.model_copy(update={"design_handoff": handoff, "acceptance_criteria": criteria})

    @staticmethod
    def _is_design_deviation(result: AgentResult) -> bool:
        return any(e.kind == "design_deviation" for e in result.evidence) or (
            result.status.value == "BLOCKED" and result.failure_category.upper() == "SPECIFICATION")

    def _design_deviation(self, rid: str, row: dict, contract: TaskContract, result: AgentResult, reason: str) -> None:
        """The implementation cannot follow the approved design: reopen the design (new version, new approval) and
        park the UI task until then, instead of letting the implementer improvise."""
        h = contract.design_handoff
        drow = self.store.task(f"{rid}:{h.design_task}")
        what = next((e.content for e in result.evidence if e.kind == "design_deviation"), "") or reason
        if drow["state"] != TaskState.VERIFIED.value:
            return
        note = (f"Implementation of {row['key']} ({result.agent_id}) cannot follow approved v{h.version}: {what[:1500]} "
                "Revise the design minimally to resolve this; keep everything else and all locked decisions.")
        self._decide(rid, f"design:{h.design_task}@v{h.version}", DecisionKind.CHANGES_REQUESTED, result.agent_id, note[:2000])
        dc = self._contract(rid, h.design_task, drow["contract_version"])
        nxt = dc.model_copy(update={"previous_attempts": [*dc.previous_attempts, note], "workspace": "", "base_ref": ""})
        nxt.version = self.store.next_version(rid, f"contract:{h.design_task}")
        nxt.contract_id = f"{nxt.task_id}@v{nxt.version}"
        from .pipeline import contract_hash
        nxt.content_hash = contract_hash(nxt)
        self.store.put(rid, f"contract:{h.design_task}", nxt)
        self.store.transition_task(drow["id"], TaskState.RETRYING, "design-handoff",
                                   f"reopened: {row['key']} cannot implement v{h.version}", contract_version=nxt.version)
        self.store.transition_task(row["id"], TaskState.BLOCKED, "design-handoff",
                                   f"waiting for a revised design {h.design_task} (implementation deviation)",
                                   {"category": "SPECIFICATION"})
        settings = self.settings(rid)
        settings.setdefault("design_waits", {})[row["key"]] = h.design_task
        self.store.put(rid, "run_settings", settings)
        for f in self.failures(rid):
            if f.task_key == row["key"] and f.status == "RECOVERING":
                self.store.put(rid, "failure", f.model_copy(update={"action": f"returned to the design agent ({h.design_task})"}))

    def _release_design_waiters(self, rid: str, design_key: str, actor: str) -> None:
        settings = self.settings(rid)
        waits = settings.get("design_waits", {})
        for key in [k for k, d in waits.items() if d == design_key]:
            row = self.store.task(f"{rid}:{key}")
            waits.pop(key)
            if row["state"] != TaskState.BLOCKED.value:
                continue
            c = self._contract(rid, key, row["contract_version"])
            nxt = c.model_copy(update={"workspace": "", "base_ref": "", "previous_attempts": [
                *c.previous_attempts, f"The design {design_key} was revised and re-approved; implement the new handoff."]})
            nxt.version = self.store.next_version(rid, f"contract:{key}")
            nxt.contract_id = f"{nxt.task_id}@v{nxt.version}"
            from .pipeline import contract_hash
            nxt.content_hash = contract_hash(nxt)
            self.store.put(rid, f"contract:{key}", nxt)
            self.store.transition_task(row["id"], TaskState.READY, actor, f"revised design {design_key} approved",
                                       contract_version=nxt.version)
            for f in self.failures(rid):
                if f.task_key == key and f.status in ("RECOVERING", "ESCALATED"):
                    self.store.put(rid, "failure", f.model_copy(update={"status": "RESOLVED", "resolved_at": now(),
                                                                         "action": f"{f.action}; resolved by the revised design"}))
        settings["design_waits"] = waits
        self.store.put(rid, "run_settings", settings)
        if self.store.run(rid)["status"] == "NEEDS_ATTENTION":
            self.store.set_run_status(rid, "EXECUTING", actor=actor, reason=f"revised design {design_key} approved")

    def _learn_design(self, rid: str, dv: DesignVersion, actor: str) -> None:
        """Approved design decisions become user-confirmed project knowledge for the next design (UX P9)."""
        project = self.store.run(rid)["project_id"]
        for decision in [*dv.output.summary.key_decisions, *dv.output.locked_decisions][:12]:
            self.knowledge.write(project, "design_decision", decision[:120], decision, "USER_CONFIRMED",
                                 f"{rid}:design:{dv.task_key}@v{dv.version}", {"actor": actor})

    # ----------------------------------------------------------------- timeouts & completion
    def _timeouts(self, rid: str) -> list[str]:
        out = []
        for row in self.store.tasks(rid):
            if row["state"] != TaskState.DISPATCHED.value:
                continue
            c = self._contract(rid, row["key"], row["contract_version"])
            if _age_seconds(row["updated_at"]) > c.time_limit_seconds:
                self.store.transition_task(row["id"], TaskState.FAILED, "orchestrator",
                                           f"no result within {c.time_limit_seconds}s", {"category": "TRANSIENT"})
                self._record_failure(rid, row["key"], row["attempts"], FailureCategory.TRANSIENT, "timeout",
                                     f"no result within {c.time_limit_seconds}s", "pending recovery", "RECOVERING")
                out.append(row["key"])
        return out

    def _completion(self, rid: str) -> str:
        rows = self.store.tasks(rid)
        states = {TaskState(r["state"]) for r in rows}
        status = self.store.run(rid)["status"]
        if rows and states <= TERMINAL:
            done = (TaskState.VERIFIED.value, TaskState.SUPERSEDED.value)      # superseded = replaced by an approved change
            new = "COMPLETED" if all(r["state"] in done for r in rows) else "COMPLETED_WITH_ISSUES"
            self.store.set_run_status(rid, new, reason=f"{sum(r['state'] == 'VERIFIED' for r in rows)}/{len(rows)} tasks verified")
            self._learn_run(rid)
            return new
        movable = {TaskState.READY, TaskState.RETRYING, TaskState.DISPATCHED, TaskState.RUNNING,
                   TaskState.COMPLETED, TaskState.VERIFICATION_PENDING, TaskState.FAILED}
        if not states & movable:
            if status != "NEEDS_ATTENTION":
                blocked = [r["key"] for r in rows if r["state"] == TaskState.BLOCKED.value]
                self.store.set_run_status(rid, "NEEDS_ATTENTION", reason=f"blocked tasks need a decision: {blocked}")
            return "NEEDS_ATTENTION"
        return status

    # ----------------------------------------------------------------- learning (MP §15, phase 14)
    def _learn_from_verified(self, rid: str, row: dict, contract: TaskContract, v: Verification) -> None:
        if not self.knowledge:
            return
        run = self.store.run(rid)
        tests_ok = any(c.name == "project_tests" and c.passed and "exit 0" in c.detail for c in v.checks)
        files = sorted({c.path for c in (self.store.get(rid, f"result:{row['key']}", AgentResult).code_changes or [])})
        self.knowledge.write(run["project_id"], "feature", f"implemented: {contract.title}",
                             f"{contract.objective} (requirements {', '.join(contract.parent_requirement_keys)}; "
                             f"files {', '.join(files[:8])})", "TEST_VERIFIED" if tests_ok else "EXECUTION_VERIFIED",
                             f"{rid}:{row['key']}@v{contract.version}", {"files": files, "verification": v.status.value})
        failures = [f for f in self.failures(rid) if f.task_key == row["key"]]
        if failures:
            for f in failures:
                if f.status != "RESOLVED":
                    self.store.put(rid, "failure", f.model_copy(update={"status": "RESOLVED", "resolved_at": now()}))
            last = failures[-1]
            self.knowledge.write(run["project_id"], "lesson", f"{contract.type.value}: {contract.title}",
                                 f"First attempt failed ({last.category.value}: {last.root_cause}); succeeded after "
                                 f"{row['attempts']} attempt(s) with verifier feedback.", "EXECUTION_VERIFIED",
                                 f"{rid}:{row['key']}")

    def _learn_run(self, rid: str) -> None:
        if not self.knowledge:
            return
        self.store.log_event(rid, "run", "knowledge", "run finished; verified outcomes recorded as project knowledge")
