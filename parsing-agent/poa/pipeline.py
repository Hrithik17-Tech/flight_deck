"""The POA workflow (MP §22 phases 1-10). A deterministic stage machine over persisted state:
each stage reads the latest stored artifacts, writes new versions, and moves the run status.

Run statuses:
  CREATED -> INTAKE_DONE -> AWAITING_CLARIFICATION | REQUIREMENTS_ACCEPTED -> GAP_ANALYSED
  -> AWAITING_PLAN_APPROVAL | PLAN_INVALID | PLAN_APPROVED -> CONTRACTS_ISSUED -> EXECUTING
  -> COMPLETED | COMPLETED_WITH_ISSUES | NEEDS_ATTENTION   (execution: see execution.py)
An LLM handoff that is still pending leaves the status unchanged and sets `waiting_for`; calling
`advance()` again resumes exactly there (completed model calls are served from the call cache)."""
from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass
from pathlib import Path

from pydantic import BaseModel

from .analysis import prompts
from .analysis.validate import STRONG_MATCH, validate_gap, validate_requirements
from .contracts import (AgentManifest, AgentResult, Classification, Decision, DecisionKind, Evidence, GapAnalysis,
                        GapReport, Level, Plan, PlanDraft, RequirementAnalysis, RequirementSet, RetryPolicy,
                        Severity, SourceDocument, SourceKind, SourceReference, TaskContract, TaskState, TaskType,
                        ValidationIssue, VerificationMethod)
from .intake.normalize import load_source, text_source
from .intel.scanner import scan_project, search, to_evidence
from .llm.service import LLMPending, LLMService
from .planning.dag import validate_plan
from .planning.design import design_plan_issues, planner_design_rules
from .planning.registry import route
from .policy.engine import Policy, gate_a, most_restrictive, needs_approval, task_risk
from .engine.workspace import detect_test_command
from .execution import ExecutionMixin
from .store.db import KnowledgeStore, Store, now


class SourceSet(BaseModel):
    documents: list[SourceDocument]


class PlanFeedback(BaseModel):
    feedback: list[str]


class WorkflowError(Exception):
    pass


@dataclass
class Pipeline(ExecutionMixin):
    store: Store
    llm: LLMService
    policy: Policy
    agents: list[AgentManifest]
    home: Path
    knowledge: KnowledgeStore | None = None

    Error = WorkflowError

    def __post_init__(self):
        if self.knowledge is None:
            self.knowledge = KnowledgeStore(self.store)

    @property
    def hub(self):
        """The shared sub-agent hub (poa.hub): POA itself, the design agent, the requester liaison and remote agents
        all call the same sub-agents through it."""
        h = self.__dict__.get("_hub")
        if h is None:
            from .hub import Hub
            h = self.__dict__.setdefault("_hub", Hub(self))      # setdefault: one hub even if two threads race here
        return h

    @property
    def flow(self):
        """The team pipeline (poa.flow): requester questions, memory agent, hand-off, monitor, resolver."""
        f = self.__dict__.get("_flow")
        if f is None:
            from .flow.engine import FlowEngine
            f = self.__dict__.setdefault("_flow", FlowEngine(self))
        return f

    @property
    def agent_auth(self):
        """Per-agent scoped tokens (poa.integrations.agent_auth)."""
        a = self.__dict__.get("_agent_auth")
        if a is None:
            from .integrations.agent_auth import AgentAuth
            a = self.__dict__.setdefault("_agent_auth", AgentAuth(self.store))
        return a

    @property
    def integrations(self):
        """Jira, pull-request bridge and Flight Control (poa.integrations.sync)."""
        i = self.__dict__.get("_integrations")
        if i is None:
            from .integrations.sync import Integrations
            i = self.__dict__.setdefault("_integrations", Integrations(self))
        return i

    def _parse_files(self, files: list[Path], first_no: int, caller: str) -> list[SourceDocument]:
        """Parse uploads in parallel through the document-parser sub-agent (bounded by its slots); order is kept."""
        raw = self.home / "raw"
        jobs = [(f, first_no + i) for i, f in enumerate(files)]
        if len(jobs) <= 1:
            return [self.hub.run("document-parser", lambda f=f, n=n: load_source(f, n, raw), caller) for f, n in jobs]
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=min(4, len(jobs)), thread_name_prefix="poa-parse") as ex:
            futs = [ex.submit(self.hub.run, "document-parser", (lambda f=f, n=n: load_source(f, n, raw)), caller)
                    for f, n in jobs]
            return [fu.result() for fu in futs]

    def _redact(self, docs: list[SourceDocument], caller: str) -> list[SourceDocument]:
        """Credentials (and PII when POA_REDACT_PII=1) never reach a model: redacted in the stored segments; the
        untouched original stays in the raw store."""
        from .skills.redact import redact_documents
        return self.hub.run("redactor", lambda: redact_documents(docs)[0], caller)

    # ================================================================ phase 1-2: intake & normalization
    def start(self, title: str, files: list[Path], texts: list[str], project_root: Path | None,
              project_id: str = "", approval_mode: str | None = None, test_command: str | None = None,
              channel: str = "cli", requester: str = "", text_kind: SourceKind = SourceKind.TEXT,
              db_url_env: str = "", project_archive=None, flow: str | None = None) -> str:
        """`project_archive` (poa.intel.archive.ProjectArchive): the existing project as a .zip or GitHub download,
        used instead of `project_root` where POA cannot read the user's disk."""
        if not files and not texts:
            raise WorkflowError("at least one source file or text is required")
        if project_archive is not None:
            if project_root is not None:
                raise WorkflowError("give either a project folder or a project archive, not both")
            project_root = self._unpack_project(project_archive.sha256, project_archive.data)
            self.store.put_blob(project_archive.sha256, f"{project_archive.name}.zip", project_archive.data)
            project_id = project_id or project_archive.name
        project_id = project_id or (project_root.name if project_root else "new-project")
        mode = most_restrictive(self.policy.approval_mode, self.policy.project_modes.get(project_id), approval_mode)
        rid = self.store.create_run(title, project_id, str(project_root.resolve()) if project_root else "", mode)
        raw = self.home / "raw"
        try:
            docs = self._parse_files(files, 1, f"poa:intake:{rid}")
        except Exception:
            self.store.set_run_status(rid, "CANCELLED", reason="a source could not be read")
            raise
        docs += [text_source(t, len(docs) + i, raw, title=f"{channel} input {i}", kind=text_kind)
                 for i, t in enumerate(texts, 1)]
        verification = self._ingest(rid, docs)                 # verify the parse on the unredacted text
        docs = self._redact(docs, f"poa:intake:{rid}")
        self.store.put(rid, "sources", SourceSet(documents=docs))
        root = str(project_root.resolve()) if project_root else ""
        self.store.put(rid, "run_settings", {
            "channel": channel, "requester": requester, "db_url_env": db_url_env,   # env var NAME only, never the URL
            "flow": flow or os.environ.get("POA_FLOW", "internal"),           # "team": the team pipeline (poa.flow)
            **({"project_archive": project_archive.describe()} if project_archive is not None else {}),
            "test_command": detect_test_command(root) if test_command is None else test_command,
            "max_parallel": self.policy.max_parallel, "max_run_cost_usd": self.policy.max_run_cost_usd})
        warn = [f"{d.id}: {w}" for d in docs for w in d.warnings]
        failed = [v for v in verification.documents if v.verdict == "FAIL"]
        if failed:
            self.store.set_run_status(rid, "INTAKE_REVIEW", reason="parse verification failed for " + "; ".join(
                f"{v.document_id} {v.filename} ({', '.join(c.name + ': ' + c.detail for c in v.checks if c.status == 'FAIL')})"
                for v in failed))
            return rid
        self.store.set_run_status(rid, "INTAKE_DONE", reason=f"{len(docs)} source(s), "
                                  f"{sum(len(d.segments) for d in docs)} segments, parse verification {verification.verdict}"
                                  + (f"; warnings: {warn}" if warn else ""))
        return rid

    def _unpack_project(self, sha: str, data: bytes) -> Path:
        from .intel.archive import ArchiveError, extract
        dest = self.home / "projects" / sha[:16]
        if not dest.is_dir():
            try:
                extract(data, dest)
            except ArchiveError as e:
                raise WorkflowError(f"project archive: {e}")
        return dest

    def materialize_project(self, rid: str) -> None:
        """Re-create an archived project's files when the scratch disk was wiped (serverless hosts, restarts)."""
        arch = self.settings(rid).get("project_archive")
        if not arch:
            return
        dest = self.home / "projects" / arch["sha256"][:16]
        if dest.is_dir():
            return
        blob = self.store.get_blob(arch["sha256"])
        if blob is None:
            raise WorkflowError("the project archive of this run is missing from the store")
        self._unpack_project(arch["sha256"], blob[1])

    def _ingest(self, rid: str, docs: list[SourceDocument]):
        """Keep every raw source in the store (the local disk may be ephemeral) and verify every parser sub-agent's
        output independently. The verification is versioned with the sources."""
        from .intake.verify_parse import verify_documents
        raw: dict[str, bytes] = {}
        for d in docs:
            path = Path(d.raw_path) if d.raw_path else None
            if path and path.is_file():
                raw[d.sha256] = path.read_bytes()
                self.store.put_blob(d.sha256, d.metadata.get("filename", d.title), raw[d.sha256])
        verification = self.hub.run("parse-verifier", lambda: verify_documents(docs, raw), f"poa:intake:{rid}")
        self.store.put(rid, "intake_verification", verification)
        return verification

    def accept_intake(self, rid: str, actor: str, reason: str) -> None:
        """Human decision after a failed parse verification: continue with what was parsed."""
        self._expect(rid, {"INTAKE_REVIEW"})
        if not reason.strip():
            raise WorkflowError("a reason is required to continue despite failed parse verification")
        self._decide(rid, "intake", DecisionKind.APPROVED, actor, reason)
        self.store.set_run_status(rid, "INTAKE_DONE", actor=actor, reason=f"parse verification accepted: {reason}")

    def raw_bytes(self, doc: SourceDocument) -> bytes | None:
        path = Path(doc.raw_path) if doc.raw_path else None
        if path and path.is_file():
            return path.read_bytes()
        blob = self.store.get_blob(doc.sha256)
        if blob is None:
            return None
        if path:                                   # restore for code that reads the file (vision)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(blob[1])
        return blob[1]

    def advance(self, rid: str, max_steps: int = 10) -> str:
        """Run stages until the run needs a human, waits for a model response, or is done. Serverless hosts pass
        max_steps=1 so one request never runs more than one stage (each stage fits in one function invocation)."""
        for _ in range(max_steps):                              # bounded: never loop forever
            status = self.store.run(rid)["status"]
            team = self.flow.enabled(rid)
            step = {"INTAKE_DONE": self._analyse,
                    "REQUIREMENTS_ACCEPTED": self.flow.scope if team else self._gap,
                    "SCOPE_CONFIRMED": self.flow.project, "PROJECT_CONFIRMED": self.flow.memory,
                    "MEMORY_CHECKED": self._gap,
                    "GAP_ANALYSED": self._plan,
                    "PLAN_APPROVED": self.flow.handoff if team else self._issue_contracts}.get(status)
            if step is None:
                return status
            try:
                step(rid)
            except LLMPending as p:
                self.store.set_run_status(rid, status, reason="waiting for model response",
                                          waiting_for=str(p.request_path))
                return status
        return self.store.run(rid)["status"]

    # ================================================================ phase 3 + gate A
    def _analyse(self, rid: str) -> None:
        docs = self.store.get(rid, "sources", SourceSet).documents
        if any(d.kind == SourceKind.PDF and d.metadata.get("scanned_pages") and not d.metadata.get("scans_transcribed")
               for d in docs):
            from .intake.normalize import extract_pdf_scans
            out = []
            for d in docs:
                data = self.raw_bytes(d) if d.kind == SourceKind.PDF and d.metadata.get("scanned_pages") \
                    and not d.metadata.get("scans_transcribed") else None
                out.append(extract_pdf_scans(d, data, self.llm, rid) if data else d)
            docs = self._redact(out, f"poa:scan:{rid}")
            self.store.put(rid, "sources", SourceSet(documents=docs))
            self._ingest(rid, docs)
        if any(d.kind == SourceKind.IMAGE and not d.segments for d in docs):
            from .intake.normalize import extract_image
            for d in docs:
                if d.kind == SourceKind.IMAGE and not d.segments:
                    self.raw_bytes(d)
            docs = [extract_image(d, self.llm, rid) if d.kind == SourceKind.IMAGE and not d.segments else d for d in docs]
            docs = self._redact(docs, f"poa:vision:{rid}")
            self.store.put(rid, "sources", SourceSet(documents=docs))
            self._ingest(rid, docs)
        previous = self.store.get(rid, "requirements", RequirementSet)
        known = self._knowledge_for(rid, " ".join(s.text for d in docs for s in d.segments))
        change = self.settings(rid).get("change")
        if change and previous is not None:
            analysis, delta_issues = self._delta_analysis(rid, previous, docs, change, known)
        else:
            analysis = self.llm.call(run_id=rid, role="analyst", purpose="requirement analysis",
                                     system=prompts.ANALYST_SYSTEM, user=prompts.analyst_user(docs, previous, known),
                                     output=RequirementAnalysis)
            delta_issues = []
        analysis, issues = validate_requirements(analysis, docs)
        issues = [*delta_issues, *issues, *self._duplicate_issues(rid, analysis)]
        version = self.store.next_version(rid, "requirements")
        draft = RequirementSet(run_id=rid, version=version, based_on_version=previous.version if previous else None,
                               source_document_ids=[d.id for d in docs], analysis=analysis, issues=issues,
                               clarification_needed=False, clarification_reasons=[])
        answers = [(s.id, s.text) for d in docs if d.kind == SourceKind.CLARIFICATION for s in d.segments]
        suppressed: list[str] = []
        reasons = gate_a(draft, self.policy, answers, suppressed)
        draft.issues = [*draft.issues, *(ValidationIssue(severity=Severity.INFO, code="QUESTION_ALREADY_ANSWERED",
                                                         message=m, subject=m.split(":")[0],
                                                         action_taken="not blocking: answered by a human clarification")
                                         for m in suppressed)]
        reasons += [f"{i.subject}: {i.message}" for i in issues
                    if i.severity == Severity.ERROR and i.code in ("NO_REQUIREMENTS", "DUPLICATE_REQUIREMENT_KEY")]
        extra_issues, extra_reasons = self._specialist_checks(rid, docs, analysis, answers)
        draft.issues = [*draft.issues, *extra_issues]
        reasons += extra_reasons
        draft.clarification_needed, draft.clarification_reasons = bool(reasons), reasons
        self.store.put(rid, "requirements", draft)
        if previous is not None:
            self._record_change_impact(rid, previous, draft)
        if reasons:
            self.store.set_run_status(rid, "AWAITING_CLARIFICATION", reason=f"Gate A: {len(reasons)} open question(s)")
        else:
            self.store.set_run_status(rid, "REQUIREMENTS_ACCEPTED",
                                      reason=f"Gate A passed: {len(analysis.requirements)} requirement(s)")

    def _specialist_checks(self, rid: str, docs, analysis, answers) -> tuple[list[ValidationIssue], list[str]]:
        """Sub-agents that review the analysis before Gate A: DPDP guard, requirement quality, and the requester's own
        open questions (Mochi request cards). A question a human clarification already answers does not block."""
        import json as _json
        from .policy.engine import answered_by
        from .skills.dpdp import assess_run
        from .skills.quality import check_all
        issues: list[ValidationIssue] = []
        reasons: list[str] = []
        sev = {"ERROR": Severity.ERROR, "WARNING": Severity.WARNING, "INFO": Severity.INFO}

        def gate(question: str, subject: str, code: str):
            sid = answered_by(question, answers)
            if sid:
                issues.append(ValidationIssue(severity=Severity.INFO, code="QUESTION_ALREADY_ANSWERED",
                                              message=f"{code}: {question[:200]}", subject=subject,
                                              action_taken=f"not blocking: answered by {sid}"))
            else:
                reasons.append(f"{subject}: {question}")

        try:
            dpdp = self.hub.run("dpdp-guard", lambda: assess_run(docs, analysis), f"poa:analysis:{rid}")
            self.store.put(rid, "dpdp", dpdp)
            for f in dpdp["findings"]:
                issues.append(ValidationIssue(severity=sev[f["severity"]], code=f["code"], message=f["message"],
                                              subject=f["subject"], action_taken="Gate A question" if f["gate"] else
                                              "reported (DPDP guard)"))
                if f["gate"]:
                    gate(f["message"], f["code"], f["code"])
        except Exception as e:  # noqa: BLE001 - a guard failure is reported, never silently ignored
            issues.append(ValidationIssue(severity=Severity.WARNING, code="DPDP_GUARD_FAILED", message=str(e)[:300],
                                          subject="dpdp", action_taken="review personal-data handling by hand"))
        try:
            quality = self.hub.run("requirement-quality", lambda: check_all(analysis), f"poa:analysis:{rid}")
            self.store.put(rid, "quality", quality)
            for q in quality["requirements"]:
                for f in q["findings"]:
                    if f["severity"] == "WARNING":
                        issues.append(ValidationIssue(severity=Severity.WARNING, code=f"QUALITY_{f['code']}",
                                                      message=f"{f['message']}. {f['question']}", subject=q["key"],
                                                      action_taken="clarify, or accept as an assumption"))
        except Exception:  # noqa: BLE001 - quality is advice
            pass
        for d in docs:
            qs = d.metadata.get("open_questions")
            if not qs:
                continue
            for i, q in enumerate(_json.loads(qs), 1):
                gate(f"{q} (asked by the requester in {d.id})", f"{d.id}-Q{i}", "REQUESTER_QUESTION")
        return issues, reasons

    def _duplicate_issues(self, rid: str, analysis) -> list[ValidationIssue]:
        """Deduplicator sub-agent: requirements that repeat each other in this run, or repeat / contradict what an
        earlier run of the same project already asked for (needs arriving twice, e.g. meeting + e-mail)."""
        from .skills.dedupe import compare
        from .contracts import RequirementSet as _RS
        try:
            def work():
                mine = [{"id": r.key, "text": f"{r.title}. {r.description} {' '.join(r.business_rules)}"}
                        for r in analysis.requirements]
                inside = compare(mine)
                run = self.store.run(rid)
                earlier = []
                for r in self.store.runs():
                    if r["id"] == rid or r["project_id"] != run["project_id"] or r["status"] == "CANCELLED":
                        continue
                    rs = self.store.get(r["id"], "requirements", _RS)
                    if rs is not None:
                        earlier += [{"id": x.key, "text": f"{x.title}. {x.description} {' '.join(x.business_rules)}",
                                     "source": r["id"]} for x in rs.analysis.requirements]
                return inside, (compare(mine, earlier) if earlier else [])
            inside, across = self.hub.run("deduplicator", work, f"poa:analysis:{rid}")
        except Exception:  # noqa: BLE001 - deduplication is advice; it never blocks the analysis
            return []
        out = []
        for d in inside:
            if d["kind"] == "duplicate":
                out.append(ValidationIssue(severity=Severity.WARNING, code="POSSIBLE_DUPLICATE_REQUIREMENT",
                                           message=f"{d['a']} and {d['b']} look like the same requirement "
                                                   f"(similarity {d['similarity']})", subject=d["a"],
                                           action_taken="review: merge them or make the difference explicit"))
        for d in across[:10]:
            if d["kind"] == "overlap":
                continue
            conflict = d["kind"] == "conflicting_numbers"
            out.append(ValidationIssue(
                severity=Severity.WARNING if conflict else Severity.INFO,
                code="CONFLICTS_WITH_EARLIER_RUN" if conflict else "REPEATS_EARLIER_RUN",
                message=f"{d['a']} {'differs in numbers from' if conflict else 'repeats'} {d['b']} of {d['b_source']} "
                        f"(similarity {d['similarity']}{', numbers ' + str(d['numbers']) if conflict else ''})",
                subject=d["a"], action_taken="check whether this is already delivered or planned in that run"))
        return out

    def clarify(self, rid: str, answers: str, actor: str) -> None:
        """Answers become a CLARIFICATION source (traceable like any document) and trigger re-analysis."""
        self._expect(rid, {"AWAITING_CLARIFICATION", "REQUIREMENTS_ACCEPTED", "GAP_ANALYSED", "AWAITING_PLAN_APPROVAL",
                           "PLAN_INVALID"})
        sources = self.store.get(rid, "sources", SourceSet)
        doc = text_source(answers, len(sources.documents) + 1, self.home / "raw",
                          title=f"clarification by {actor}", kind=SourceKind.CLARIFICATION)
        self._ingest(rid, [*sources.documents, doc])
        [doc] = self._redact([doc], f"poa:clarify:{rid}")
        self.store.put(rid, "sources", SourceSet(documents=[*sources.documents, doc]))
        self._decide(rid, "requirements", DecisionKind.ANSWERED, actor, f"{len(doc.segments)} clarification segment(s)")
        project = self.store.run(rid)["project_id"]
        for seg in doc.segments:
            self.knowledge.write(project, "decision", seg.text[:120], seg.text, "USER_CONFIRMED",
                                 f"{rid}:{seg.id}", {"actor": actor})
        self.store.set_run_status(rid, "INTAKE_DONE", actor=actor, reason="clarification received; re-analysing")

    CHANGE_STATUSES = {"CONTRACTS_ISSUED", "EXECUTING", "NEEDS_ATTENTION", "COMPLETED", "COMPLETED_WITH_ISSUES"}

    def change_requirements(self, rid: str, text: str, actor: str, files: list[Path] | None = None) -> None:
        """Requirement change after contracts were issued (MP §17). The change becomes a traceable source,
        execution pauses, requirements are re-analysed and diffed, and a delta plan is produced for approval."""
        self._expect(rid, self.CHANGE_STATUSES)
        if not text.strip() and not files:
            raise WorkflowError("describe the change (text or documents)")
        sources = self.store.get(rid, "sources", SourceSet)
        docs = list(sources.documents)
        first_change_doc = len(docs) + 1
        raw = self.home / "raw"
        new = self._parse_files(list(files or []), len(docs) + 1, f"poa:change:{rid}")
        if text.strip():
            new.append(text_source(text, len(docs) + len(new) + 1, raw, title=f"change request by {actor}",
                                   kind=SourceKind.CLARIFICATION))
        self._ingest(rid, [*docs, *new])
        docs += self._redact(new, f"poa:change:{rid}")
        self.store.put(rid, "sources", SourceSet(documents=docs))
        reqs = self.store.get(rid, "requirements", RequirementSet)
        plan = self.store.get(rid, "plan", Plan)
        settings = self.settings(rid)
        settings["change"] = {"requested_by": actor, "from_requirements": reqs.version, "from_plan": plan.version,
                              "requested_at": now(), "first_doc": first_change_doc}
        self.store.put(rid, "run_settings", settings)
        self._decide(rid, "requirements", DecisionKind.ANSWERED, actor, "requirement change requested")
        self.store.set_run_status(rid, "INTAKE_DONE", actor=actor, reason="requirement change: execution paused, re-analysing")

    def _delta_analysis(self, rid, previous: RequirementSet, docs, change: dict, known):
        """Change mode: the model reports only the delta; POA merges it deterministically, so requirements the change
        does not touch keep their exact text (and their tasks are kept)."""
        from .analysis.validate import _check_quotes, _norm
        from .contracts import RequirementDelta
        change_docs = [d for d in docs if int(d.id.split("-")[1]) >= change.get("first_doc", len(docs))]
        delta = self.llm.call(run_id=rid, role="analyst", purpose="requirement change analysis",
                              system=prompts.DELTA_SYSTEM, user=prompts.delta_user(previous, change_docs, known),
                              output=RequirementDelta)
        issues: list[ValidationIssue] = []
        change_seg = {s.id: _norm(s.text) for d in change_docs for s in d.segments}
        all_seg = {s.id: _norm(s.text) for d in docs for s in d.segments}

        def supported(item) -> bool:
            quotes = _check_quotes(item.source_quotes, all_seg, item.key, issues)
            item.source_quotes = quotes
            ok = any(q.segment_id in change_seg for q in quotes)
            if not ok:
                issues.append(ValidationIssue(severity=Severity.ERROR, code="CHANGE_NOT_IN_CHANGE_REQUEST", subject=item.key,
                                              message="claimed change has no verbatim quote from the change request",
                                              action_taken="change ignored; previous version kept"))
            return ok

        current = {r.key: r for r in previous.analysis.requirements}
        order = [r.key for r in previous.analysis.requirements]
        for r in delta.modified:
            if r.key not in current:
                issues.append(ValidationIssue(severity=Severity.WARNING, code="MODIFIED_UNKNOWN_KEY", subject=r.key,
                                              message="modified requirement does not exist; treated as added"))
                delta.added.append(r)
            elif supported(r):
                current[r.key] = r.model_copy(update={"source_quotes": [*r.source_quotes, *current[r.key].source_quotes]})
        for x in delta.removed:
            if x.key in current and supported(x):
                del current[x.key]
                order.remove(x.key)
        nums = [int(k.split("-")[1]) for k in order + [r.key for r in previous.analysis.requirements] if k.split("-")[1].isdigit()]
        nxt = max(nums or [0]) + 1
        for r in delta.added:
            if not supported(r):
                continue
            if r.key in current or r.key in [x.key for x in previous.analysis.requirements]:
                issues.append(ValidationIssue(severity=Severity.INFO, code="ADDED_KEY_RENUMBERED", subject=r.key,
                                              message=f"added requirement reused key {r.key}", action_taken=f"renamed R-{nxt:03d}"))
                r = r.model_copy(update={"key": f"R-{nxt:03d}"})
            current[r.key] = r
            order.append(r.key)
            nxt = max(nxt, int(r.key.split("-")[1]) + 1) if r.key.split("-")[1].isdigit() else nxt + 1
        a = previous.analysis.model_copy(deep=True)
        a.requirements = [current[k] for k in order]
        a.document_summary = f"{a.document_summary}\nChange: {delta.change_summary}"
        a.ambiguities, a.contradictions = delta.ambiguities, delta.contradictions
        a.missing_information = delta.missing_information
        a.assumptions = [*a.assumptions, *delta.assumptions]
        a.risks = [*a.risks, *delta.risks]
        return a, issues

    @staticmethod
    def _renumber_new_tasks(draft: PlanDraft, used_keys: set[str]) -> tuple[PlanDraft, dict[str, str]]:
        """Give every new task that reuses an existing key a fresh key, and update dependencies between new tasks.
        A dependency on a reused key that is not a new task keeps pointing at the existing (kept) task."""
        nums = [int(k.split("-")[1]) for k in used_keys | {t.key for t in draft.tasks}
                if k.startswith("T-") and k.split("-")[1].isdigit()]
        nxt = max(nums or [0]) + 1
        renamed: dict[str, str] = {}
        for t in draft.tasks:
            if t.key in used_keys:
                renamed[t.key] = f"T-{nxt:02d}"
                nxt += 1
        if not renamed:
            return draft, {}
        tasks = [t.model_copy(update={"key": renamed.get(t.key, t.key),
                                      "depends_on": [renamed.get(d, d) for d in t.depends_on]}) for t in draft.tasks]
        return draft.model_copy(update={"tasks": tasks}), renamed

    def _change_impact(self, rid: str, diff: dict) -> dict:
        """Deterministic effect of a requirement diff on existing tasks."""
        plan = self.store.get(rid, "plan", Plan)
        rows = {t["key"]: t for t in self.store.tasks(rid)}
        removed, modified = set(diff["removed"]), set(diff["modified"])
        out = []
        for t in plan.draft.tasks:
            state = rows.get(t.key, {}).get("state", "PLANNED")
            if state in ("SUPERSEDED", "CANCELLED", "REJECTED"):
                continue
            keys = set(t.requirement_keys)
            if keys & modified:
                action = "REWORK" if state == "VERIFIED" else "REPLACE"
                why = f"requirement(s) {sorted(keys & modified)} changed"
            elif keys & removed and not keys - removed:
                action = "REVERT_REVIEW" if state == "VERIFIED" else "CANCEL"
                why = f"requirement(s) {sorted(keys & removed)} removed"
            else:
                action = "KEEP"
                why = "requirements unchanged" + (f"; drops removed {sorted(keys & removed)}" if keys & removed else "")
            out.append({"key": t.key, "title": t.title, "state": state, "action": action, "reason": why})
        return {"diff": diff, "tasks": out}

    def accept_requirements(self, rid: str, actor: str, reason: str) -> None:
        """Human override of Gate A: proceed with the documented assumptions."""
        self._expect(rid, {"AWAITING_CLARIFICATION"})
        if not reason.strip():
            raise WorkflowError("a reason is required to proceed without clarification")
        req = self.store.get(rid, "requirements", RequirementSet)
        self._decide(rid, f"requirements@v{req.version}", DecisionKind.APPROVED, actor, reason)
        self.store.set_run_status(rid, "REQUIREMENTS_ACCEPTED", actor=actor, reason=f"Gate A overridden: {reason}")

    def _record_change_impact(self, rid: str, old: RequirementSet, new: RequirementSet) -> None:
        change = self.settings(rid).get("change")
        if change:                                   # measure the change against the pre-change baseline
            old = self.store.get(rid, "requirements", RequirementSet, version=change["from_requirements"]) or old
        o = {r.key: r for r in old.analysis.requirements}
        n = {r.key: r for r in new.analysis.requirements}

        def sig(r):
            return json.dumps([r.description, r.business_rules, [c.statement for c in r.acceptance_criteria],
                               r.priority.value, r.constraints], sort_keys=True)
        diff = {"added": sorted(set(n) - set(o)), "removed": sorted(set(o) - set(n)),
                "modified": sorted(k for k in set(o) & set(n) if sig(o[k]) != sig(n[k])),
                "unchanged": sorted(k for k in set(o) & set(n) if sig(o[k]) == sig(n[k]))}
        self.store.log_event(rid, f"requirements@v{new.version}", "system",
                             f"change vs v{old.version}: +{len(diff['added'])} -{len(diff['removed'])} "
                             f"~{len(diff['modified'])}", diff)
        if self.settings(rid).get("change") and self.store.get(rid, "plan", Plan):
            impact = self._change_impact(rid, diff)
            self.store.put(rid, "change_impact", impact)

    # ================================================================ phase 4-5: project intelligence, gap & impact
    def _gap(self, rid: str) -> None:
        run = self.store.run(rid)
        reqs = self.store.get(rid, "requirements", RequirementSet)
        self.materialize_project(rid)
        root = Path(run["project_root"]) if run["project_root"] else None
        profile, index = scan_project(root)
        arch = self.settings(rid).get("project_archive")
        if arch and index is not None:          # name the exact snapshot that was scanned
            scheme = (arch.get("source") or "github:").split(":", 1)[0]
            profile = profile.model_copy(update={"revision": f"{scheme}:{arch['commit']}" if arch.get("commit")
                                                 else f"zip:{arch['sha256'][:12]}"})
        db_env = self.settings(rid).get("db_url_env", "")
        if db_env and index is not None:
            import os
            from .intel.scanner import scan_database
            url = os.environ.get(db_env, "")
            if not url:
                profile.warnings.append(f"database introspection skipped: environment variable {db_env} is not set")
            else:
                try:
                    scan_database(index, profile, url)
                except Exception as e:  # a database problem must not stop the analysis
                    profile.warnings.append(f"database introspection failed: {type(e).__name__}: {str(e)[:200]}")
        evidence: list[Evidence] = []
        by_req: dict[str, list[Evidence]] = {}
        searches: dict[str, list[str]] = {}
        strong: dict[str, list[str]] = {}
        seen: dict[tuple[str, int], Evidence] = {}
        for r in reqs.analysis.requirements:
            terms = list(dict.fromkeys([*r.search_hints, r.title]))
            searches[r.key] = terms
            by_req[r.key] = []
            if index is None:
                continue
            for score, item, matched in search(index, terms, limit=6):
                key = (item.path, item.line)
                if key not in seen:
                    seen[key] = to_evidence(index, item, f"E-{len(seen) + 1:03d}", matched)
                    evidence.append(seen[key])
                by_req[r.key].append(seen[key].model_copy(update={"matched_terms": matched}))  # per-requirement terms
                if score >= STRONG_MATCH:
                    strong.setdefault(r.key, []).append(seen[key].id)
        # The memory agent's graph is evidence too. Without it, a project POA cannot scan (always the case on
        # serverless) looked "new", and the gap analysis was told there is no existing code even when the memory agent
        # had just reported the feature as partly built (live test, 7 Dec 2026).
        mem_ev = self._memory_evidence(rid, len(evidence))
        for rk, items in mem_ev.items():
            evidence.extend(items)
            by_req.setdefault(rk, []).extend(items)
        if index is None and mem_ev:
            rep = self._latest_dict(rid, "memory_report") or {}
            profile = profile.model_copy(update={
                "mode": "existing", "revision": f"memory:{rep.get('revision') or 'unknown'}",
                "warnings": [*profile.warnings, "no code was scanned: the evidence comes from the memory agent's project "
                                                "graph (routes and files it named), not from reading the code"]})
        from .intel.codecommit import repo_context
        ctx_path, ctx_text = repo_context(root)
        mem = self.flow.memory_context(rid)
        if mem:
            ctx_path = "memory agent" + (f" + {ctx_path}" if ctx_path else "")
            ctx_text = mem + ("\n\n" + ctx_text if ctx_text else "")
        if ctx_text:
            self.store.log_event(rid, "gap", "orchestrator", f"Context Agent summary {ctx_path} read as project context "
                                 f"({len(ctx_text)} characters, snapshot {profile.revision or 'local'})")
        analysis = self.llm.call(run_id=rid, role="analyst", purpose="gap & impact analysis",
                                 system=prompts.GAP_SYSTEM,
                                 user=prompts.gap_user(reqs, profile, by_req, repo_context=ctx_text, context_path=ctx_path),
                                 output=GapAnalysis)
        analysis, issues = validate_gap(analysis, [r.key for r in reqs.analysis.requirements], evidence, index,
                                        strong, new_project=index is None and not mem_ev)
        version = self.store.next_version(rid, "gap")
        self.store.put(rid, "gap", GapReport(run_id=rid, version=version, requirement_set_version=reqs.version,
                                             profile=profile, evidence=evidence, searches=searches,
                                             analysis=analysis, issues=issues))
        self._learn_from_gap(rid, reqs, profile, evidence, analysis)
        counts: dict[str, int] = {}
        for f in analysis.findings:
            counts[f.classification.value] = counts.get(f.classification.value, 0) + 1
        self.store.set_run_status(rid, "GAP_ANALYSED", reason=f"{profile.mode} project; {counts}")

    # ================================================================ phase 7-9: solution, plan, routing, gate B
    def capability_vocabulary(self) -> list[str]:
        return sorted({c for a in self.agents if a.available and not a.test_only for c in a.capabilities if c != "*"})

    def _plan(self, rid: str) -> None:
        reqs = self.store.get(rid, "requirements", RequirementSet)
        gap = self.store.get(rid, "gap", GapReport)
        fb = self.store.get(rid, "plan_feedback", PlanFeedback)
        feedback = list(fb.feedback) if fb else []
        change = self.settings(rid).get("change")
        impact = self._latest_dict(rid, "change_impact") if change else None
        previous = self.store.get(rid, "plan", Plan) if change else None
        kept = []
        if previous and impact:
            keep_keys = {t["key"] for t in impact["tasks"] if t["action"] == "KEEP"}
            removed = set(impact["diff"]["removed"])
            kept = [t.model_copy(update={"requirement_keys": [k for k in t.requirement_keys if k not in removed]})
                    for t in previous.draft.tasks if t.key in keep_keys]
        used_keys = {t["key"] for t in self.store.tasks(rid)} | ({t.key for t in previous.draft.tasks} if previous else set())
        classes = {f.requirement_key: f.classification for f in gap.analysis.findings}
        draft = None
        waves: list[list[str]] = []
        issues: list[ValidationIssue] = []
        design_mode = self.policy.design_mode_for(self.store.run(rid)["project_id"])
        for attempt in (1, 2):                                  # bounded replanning on validation errors
            change_ctx = prompts.change_context(impact, kept, used_keys) if impact else ""
            draft = self.llm.call(run_id=rid, role="planner",
                                  purpose=f"{'change delta' if impact else 'solution & task'} plan (attempt {attempt})",
                                  system=prompts.PLANNER_SYSTEM + planner_design_rules(design_mode)
                                  + (prompts.CHANGE_RULES if impact else ""),
                                  user=prompts.planner_user(reqs, gap, self.capability_vocabulary(),
                                                            [t.value for t in TaskType], self.policy.max_tasks, feedback,
                                                            self._knowledge_for(rid, " ".join(
                                                                r.title + " " + r.description for r in reqs.analysis.requirements)))
                                  + change_ctx,
                                  output=PlanDraft)
            renamed: dict[str, str] = {}
            if impact:                                             # merge the delta into the work that is kept
                draft, renamed = self._renumber_new_tasks(draft, used_keys)
                draft = draft.model_copy(update={"tasks": [*kept, *draft.tasks]})
            waves, issues = validate_plan(draft, reqs, classes)
            issues += design_plan_issues(draft, reqs, design_mode)   # no UI built before a design exists
            if renamed:
                issues.append(ValidationIssue(severity=Severity.INFO, code="TASK_KEYS_RENUMBERED",
                                              message=f"new tasks reused existing keys; renumbered {renamed}",
                                              action_taken="keys and dependencies updated"))
            if len(draft.tasks) > self.policy.max_tasks:
                issues.append(ValidationIssue(severity=Severity.ERROR, code="TOO_MANY_TASKS",
                                              message=f"{len(draft.tasks)} tasks exceed the limit {self.policy.max_tasks}"))
            errors = [f"{i.subject}: {i.message}".strip(": ") for i in issues if i.severity == Severity.ERROR]
            if not errors:
                break
            feedback = feedback + errors
        assert draft is not None
        mode = self.store.run(rid)["approval_mode"]
        reliability = self.measured_reliability()
        prev_assign = {a.task_key: a for a in previous.assignments} if previous else {}
        kept_keys = {t.key for t in kept}
        assignments = [prev_assign[t.key] if t.key in kept_keys and t.key in prev_assign else route(t, self.agents, reliability)
                       for t in draft.tasks]
        task_risk_map = {t.key: task_risk(t, self.policy)[0] for t in draft.tasks}
        reasons = self._gate_b(rid, draft, assignments)
        if impact:
            n = {a: sum(1 for t in impact["tasks"] if t["action"] == a) for a in ("KEEP", "REPLACE", "CANCEL", "REWORK", "REVERT_REVIEW")}
            reasons.insert(0, f"requirement change: keep {n['KEEP']}, replace {n['REPLACE']}, cancel {n['CANCEL']}, "
                              f"rework verified {n['REWORK']}, review removed-but-implemented {n['REVERT_REVIEW']}; "
                              f"{len(draft.tasks) - len(kept)} new task(s)")
            for t in impact["tasks"]:
                if t["action"] == "REVERT_REVIEW":
                    issues.append(ValidationIssue(severity=Severity.WARNING, code="REMOVED_REQUIREMENT_IMPLEMENTED",
                                                  subject=t["key"], message=f"{t['key']} was verified for a requirement that "
                                                  "is now removed; its code is still in the project unless a new task removes it"))
        errors = [i for i in issues if i.severity == Severity.ERROR]
        version = self.store.next_version(rid, "plan")
        plan = Plan(run_id=rid, version=version, requirement_set_version=reqs.version, gap_report_version=gap.version,
                    draft=draft, waves=waves, assignments=assignments, task_risk=task_risk_map,
                    approval_required=bool(reasons) or bool(errors), approval_reasons=reasons, issues=issues)
        self.store.put(rid, "plan", plan)
        if errors:
            self.store.set_run_status(rid, "PLAN_INVALID",
                                      reason=f"{len(errors)} validation error(s) remain after replanning")
        elif plan.approval_required or impact:
            if impact and not plan.approval_required:
                self.store.put(rid, "plan", plan.model_copy(update={"version": self.store.next_version(rid, "plan"),
                                                                    "approval_required": True}))
            self.store.set_run_status(rid, "AWAITING_PLAN_APPROVAL", reason=f"Gate B: {len(reasons)} reason(s)")
        else:
            self._decide(rid, f"plan@v{version}", DecisionKind.APPROVED, "policy", f"auto-approved under '{mode}'")
            self.store.set_run_status(rid, "PLAN_APPROVED", reason="no task requires approval under policy")

    def task_mode(self, rid: str, task) -> str:
        """Effective approval mode for one task: most restrictive of run (already global+project), requirement
        and task overrides (MP §6: global / project / requirement / task)."""
        ov = self.settings(rid).get("overrides", {})
        return most_restrictive(self.store.run(rid)["approval_mode"],
                                *(ov.get("requirements", {}).get(k) for k in task.requirement_keys),
                                ov.get("tasks", {}).get(task.key))

    def _gate_b(self, rid: str, draft: PlanDraft, assignments) -> list[str]:
        reasons: list[str] = []
        if self.settings(rid).get("memory_degraded"):
            reasons.append("the memory agent did not answer: the gap analysis rests on POA's own scan, so a person approves")
        for t in draft.tasks:
            lvl, why = task_risk(t, self.policy)
            mode = self.task_mode(rid, t)
            if needs_approval(lvl, mode):
                reasons.append(f"{t.key} risk {lvl.value} ({'; '.join(why)}) requires approval under '{mode}'")
        for a in assignments:
            if a.agent_id is None:
                reasons.append(f"{a.task_key}: no agent has capabilities {a.missing_capabilities} — task will be BLOCKED")
        return reasons

    def set_override(self, rid: str, scope: str, key: str, mode: str, actor: str) -> None:
        """Tighten approval for one requirement or task before the plan is approved. Overrides can only make
        approval stricter than the run's mode; a looser value is refused rather than silently ignored."""
        if scope not in ("requirements", "tasks"):
            raise WorkflowError("scope must be 'requirements' or 'tasks'")
        status = self._expect(rid, {"INTAKE_DONE", "AWAITING_CLARIFICATION", "REQUIREMENTS_ACCEPTED", "GAP_ANALYSED",
                                    "AWAITING_PLAN_APPROVAL", "PLAN_INVALID"})
        run_mode = self.store.run(rid)["approval_mode"]
        if most_restrictive(run_mode, mode) != mode or mode == run_mode:
            raise WorkflowError(f"'{mode}' is not stricter than the run's '{run_mode}'; overrides can only tighten approval")
        settings = self.settings(rid)
        ov = settings.setdefault("overrides", {"requirements": {}, "tasks": {}})
        ov.setdefault(scope, {})[key] = mode
        self.store.put(rid, "run_settings", settings)
        self._decide(rid, f"policy:{scope[:-1]}:{key}", DecisionKind.APPROVED, actor, f"approval mode -> {mode}")
        plan = self.store.get(rid, "plan", Plan)
        if plan and status in ("AWAITING_PLAN_APPROVAL", "PLAN_INVALID"):      # re-evaluate Gate B, no model call
            reasons = self._gate_b(rid, plan.draft, plan.assignments)
            self.store.put(rid, "plan", plan.model_copy(update={"version": self.store.next_version(rid, "plan"),
                                                                "approval_reasons": reasons, "approval_required": True}))

    def approve_plan(self, rid: str, actor: str, reason: str, accept_issues: bool = False) -> str:
        status = self._expect(rid, {"AWAITING_PLAN_APPROVAL", "PLAN_INVALID"})
        if status == "PLAN_INVALID" and not accept_issues:
            raise WorkflowError("the plan has validation errors; reject it with feedback, or approve with "
                                "--accept-issues to proceed knowingly")
        plan = self.store.get(rid, "plan", Plan)
        self._decide(rid, f"plan@v{plan.version}", DecisionKind.APPROVED, actor, reason or "approved")
        self.store.set_run_status(rid, "PLAN_APPROVED", actor=actor, reason=reason or "plan approved")
        return self.advance(rid)

    def reject_plan(self, rid: str, actor: str, feedback: str) -> str:
        self._expect(rid, {"AWAITING_PLAN_APPROVAL", "PLAN_INVALID"})
        if not feedback.strip():
            raise WorkflowError("feedback is required when rejecting a plan")
        plan = self.store.get(rid, "plan", Plan)
        self._decide(rid, f"plan@v{plan.version}", DecisionKind.CHANGES_REQUESTED, actor, feedback)
        prev = self.store.get(rid, "plan_feedback", PlanFeedback)
        self.store.put(rid, "plan_feedback", PlanFeedback(feedback=[*(prev.feedback if prev else []),
                                                                    f"reviewer ({actor}): {feedback}"]))
        self.store.set_run_status(rid, "GAP_ANALYSED", actor=actor, reason="plan rejected; replanning")
        return self.advance(rid)

    # ================================================================ task contracts (MP §9)
    def _apply_change(self, rid: str) -> None:
        change = self.settings(rid).get("change")
        impact = self._latest_dict(rid, "change_impact") if change else None
        if not impact:
            return
        rows = {t["key"]: t for t in self.store.tasks(rid)}
        for t in impact["tasks"]:
            row = rows.get(t["key"])
            if not row or t["action"] == "KEEP":
                continue
            state = row["state"]
            reason = f"requirement change: {t['action'].lower().replace('_', ' ')} ({t['reason']})"
            if state in ("DISPATCHED", "RUNNING", "RETRYING"):
                stale = self.home / "handoff" / rid / "tasks" / f"{t['key']}.contract.json"
                if stale.exists():
                    stale.replace(stale.with_name(f"{t['key']}.contract.withdrawn-v{row['contract_version']}.json"))
                self.store.transition_task(row["id"], TaskState.CANCELLED, "change-control", reason)
            elif state in ("COMPLETED", "VERIFICATION_PENDING"):
                if state == "COMPLETED":
                    self.store.transition_task(row["id"], TaskState.VERIFICATION_PENDING, "change-control", reason)
                self.store.transition_task(row["id"], TaskState.FAILED, "change-control", reason, {"category": "SPECIFICATION"})
                self.store.transition_task(row["id"], TaskState.SUPERSEDED, "change-control", reason)
            elif state not in ("SUPERSEDED", "CANCELLED", "REJECTED"):
                self.store.transition_task(row["id"], TaskState.SUPERSEDED, "change-control", reason)
        settings = self.settings(rid)
        settings["change"] = None
        settings.setdefault("change_history", []).append({**change, "applied_at": now(),
                                                          "impact": {t["key"]: t["action"] for t in impact["tasks"]}})
        self.store.put(rid, "run_settings", settings)

    def _latest_dict(self, rid: str, kind: str) -> dict | None:
        from sqlalchemy import select
        from .store.db import artifacts
        with self.store.engine.connect() as c:
            row = c.execute(select(artifacts.c.data).where(artifacts.c.run_id == rid, artifacts.c.kind == kind)
                            .order_by(artifacts.c.version.desc()).limit(1)).first()
        return dict(row[0]) if row else None

    def _issue_contracts(self, rid: str) -> None:
        self._apply_change(rid)
        run = self.store.run(rid)
        plan = self.store.get(rid, "plan", Plan)
        reqs = self.store.get(rid, "requirements", RequirementSet)
        gap = self.store.get(rid, "gap", GapReport)
        docs = self.store.get(rid, "sources", SourceSet).documents
        anchors = {s.id: s.anchor for d in docs for s in d.segments}
        req_by = {r.key: r for r in reqs.analysis.requirements}
        find_by = {f.requirement_key: f for f in gap.analysis.findings}
        ev_by = {e.id: e for e in gap.evidence}
        agent_by = {a.id: a for a in self.agents}
        assign = {a.task_key: a for a in plan.assignments}
        existing = {t["key"] for t in self.store.tasks(rid)}
        for t in plan.draft.tasks:
            if t.key in existing:
                continue
            a = assign[t.key]
            agent = agent_by.get(a.agent_id) if a.agent_id else None
            parents = [req_by[k] for k in t.requirement_keys if k in req_by]
            findings = [find_by[k] for k in t.requirement_keys if k in find_by]
            ev_ids = list(dict.fromkeys(e for f in findings for e in
                                        [*f.evidence_ids, *(x for i in f.impacts for x in i.evidence_ids)]))
            risk = plan.task_risk[t.key]
            approval = "APPROVED" if needs_approval(risk, self.task_mode(rid, t)) else "NOT_REQUIRED"   # after Gate B
            tid = self.store.create_task(rid, t.key, plan.version, a.agent_id)
            method_evidence = {VerificationMethod.AUTOMATED_TEST: "test command and its output",
                               VerificationMethod.BUILD: "build log", VerificationMethod.STATIC_CHECK: "lint/analyzer output",
                               VerificationMethod.INSPECTION: "diff of changed files",
                               VerificationMethod.DEMO: "observable output (response / screenshot)",
                               VerificationMethod.ANALYSIS: "written analysis with references"}
            c = TaskContract(
                contract_id=f"{tid}@v1", task_id=tid, version=1, run_id=rid, project_id=run["project_id"],
                plan_version=plan.version, requirement_set_version=reqs.version,
                parent_requirement_keys=t.requirement_keys, title=t.title, type=t.type, objective=t.objective,
                description=t.description,
                context=f"Business problem: {reqs.analysis.business_problem}\nSolution: {plan.draft.solution.summary}",
                source_references=[SourceReference(segment_id=q.segment_id, anchor=anchors.get(q.segment_id, ""),
                                                   quote=q.quote) for r in parents for q in r.source_quotes],
                project_references=[ev_by[e] for e in ev_ids if e in ev_by],
                existing_functionality=[x for f in findings for x in f.existing_components],
                required_modifications=[x for f in findings for x in f.required_changes],
                expected_outcome=t.objective, scope_in=t.in_scope, scope_out=t.out_of_scope, files_hint=t.files_hint,
                dependencies=[f"{rid}:{d}" for d in t.depends_on], upstream_results=[],
                assumptions=[*(x for r in parents for x in r.assumptions), *plan.draft.solution.assumptions],
                constraints=[x for r in parents for x in r.constraints],
                business_rules=list(dict.fromkeys([*t.business_rules, *(x for r in parents for x in r.business_rules)])),
                edge_cases=list(dict.fromkeys([*t.edge_cases, *(x for r in parents for x in r.edge_cases)])),
                acceptance_criteria=t.acceptance_criteria,
                requirement_criteria=[f"{r.key}/{ac.id}: {ac.statement}" for r in parents for ac in r.acceptance_criteria],
                verification_requirements=[f"{ac.id} via {ac.verification_method.value}" for ac in t.acceptance_criteria],
                risk=risk, priority=t.priority, assigned_agent=a.agent_id, required_capabilities=t.required_capabilities,
                permissions=agent.permissions if agent else [], execution_mode=agent.execution_mode if agent else "none",
                approval_status=approval, expected_artifacts=t.expected_artifacts,
                expected_evidence=sorted({method_evidence[ac.verification_method] for ac in t.acceptance_criteria}),
                retry_policy=RetryPolicy(), time_limit_seconds=3600, cost_limit_usd=5.0)
            c.content_hash = contract_hash(c)
            self.store.put(rid, f"contract:{t.key}", c)
            self.store.transition_task(tid, TaskState.PLANNED, "planner", "contract v1 issued", contract_version=1)
            if a.agent_id is None:
                self.store.transition_task(tid, TaskState.BLOCKED, "router",
                                           f"no agent provides {a.missing_capabilities}")
            elif approval == "APPROVED":
                self.store.transition_task(tid, TaskState.AWAITING_APPROVAL, "policy", f"risk {risk.value}")
                self.store.transition_task(tid, TaskState.APPROVED, "plan-approval", f"covered by plan@v{plan.version} approval")
        self._promote_ready(rid)
        self.store.set_run_status(rid, "CONTRACTS_ISSUED", reason=f"{len(plan.draft.tasks)} contract(s) issued")

    def _promote_ready(self, rid: str) -> None:
        """A task becomes READY when every dependency is VERIFIED (not merely 'completed')."""
        rows = {t["key"]: t for t in self.store.tasks(rid)}
        plan = self.store.get(rid, "plan", Plan)
        deps = {t.key: t.depends_on for t in plan.draft.tasks}
        for key, row in rows.items():
            if row["state"] not in (TaskState.PLANNED.value, TaskState.APPROVED.value):
                continue
            if all(rows.get(d, {}).get("state") == TaskState.VERIFIED.value for d in deps.get(key, [])):
                self.store.transition_task(row["id"], TaskState.READY, "orchestrator", "all dependencies verified")

    # ================================================================ helpers
    def _expect(self, rid: str, allowed: set[str]) -> str:
        status = self.store.run(rid)["status"]
        if status not in allowed:
            raise WorkflowError(f"run {rid} is {status}; this action needs one of {sorted(allowed)}")
        return status

    def _memory_evidence(self, rid: str, start: int) -> dict[str, list[Evidence]]:
        """Evidence items from the memory agent's answer: only features it found (exists / partial), and only the
        exact routes, files and graph IDs it named. "Unconfirmed" and "missing" give no evidence."""
        import re as _re
        from .contracts.project import EvidenceKind
        if self.settings(rid).get("project_new"):
            return {}
        rep = self._latest_dict(rid, "memory_report") or {}
        out: dict[str, list[Evidence]] = {}
        n = start
        for f in rep.get("features", []):
            if str(f.get("status", "")).lower() not in ("exists", "partial"):
                continue
            key = str(f.get("key") or "")
            for w in [str(x) for x in f.get("where", [])][:6]:
                n += 1
                route = _re.match(r"^(GET|POST|PUT|PATCH|DELETE|PAGE) ", w)
                m = _re.match(r"^(.+?):(\d+)$", w) if not route else None
                kind = (EvidenceKind.ROUTE if route else EvidenceKind.TEST if "test" in w.lower()
                        else EvidenceKind.FILE if m or "/" in w else EvidenceKind.SYMBOL)
                out.setdefault(key, []).append(Evidence(
                    id=f"M-{n:03d}", kind=kind, path=(m.group(1) if m else w), line=int(m.group(2)) if m else 0,
                    name=w, excerpt=f"memory agent ({f.get('status')}): {str(f.get('notes', ''))[:400]}",
                    revision=str(rep.get("revision") or ""), matched_terms=[f"memory agent: {f.get('status')}"]))
        return out

    def _knowledge_for(self, rid: str, text: str) -> list[dict]:
        return self.knowledge.relevant(self.store.run(rid)["project_id"], text) if self.knowledge else []

    def _learn_from_gap(self, rid, reqs, profile, evidence, analysis) -> None:
        """Feature catalogue (MP §16): existing functionality found WITH resolvable code evidence."""
        if profile.mode != "existing":
            return
        project = self.store.run(rid)["project_id"]
        ev = {e.id: e for e in evidence}
        titles = {r.key: r.title for r in reqs.analysis.requirements}
        for f in analysis.findings:
            if f.classification.value in ("EXISTING", "REUSE", "EXTEND") and f.evidence_ids:
                refs = [ev[i] for i in f.evidence_ids if i in ev]
                where = "; ".join(f"{e.path}:{e.line}" for e in refs[:6])
                what = ", ".join(f.existing_components) or f.rationale[:200]
                self.knowledge.write(project, "feature", f"existing: {titles[f.requirement_key]}", f"{what} at {where}",
                                     "CODE_VERIFIED", f"{rid}:{f.requirement_key}@{profile.revision}",
                                     {"classification": f.classification.value, "revision": profile.revision,
                                      "files": sorted({e.path for e in refs})})
        for note in analysis.architecture_notes:
            self.knowledge.write(project, "lesson", note[:120], note, "INFERRED", f"{rid}:gap")

    def _decide(self, rid: str, subject: str, kind: DecisionKind, actor: str, reason: str) -> None:
        n = self.store.next_version(rid, "decision")
        self.store.put(rid, "decision", Decision(id=f"DEC-{n:03d}", run_id=rid, subject=subject, kind=kind,
                                                 actor=actor, reason=reason, created_at=now()))


def contract_hash(c: TaskContract) -> str:
    data = c.model_dump(mode="json", exclude={"content_hash"})
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode("utf-8")).hexdigest()


__all__ = ["Pipeline", "SourceSet", "PlanFeedback", "WorkflowError", "contract_hash", "Classification"]
