"""POA's side of the team pipeline.

Stages POA runs (run statuses):
  REQUIREMENTS_ACCEPTED -> scope()   -> AWAITING_REQUESTER (what to build)        -> SCOPE_CONFIRMED
  SCOPE_CONFIRMED       -> project() -> AWAITING_REQUESTER (which project) or auto -> PROJECT_CONFIRMED
  PROJECT_CONFIRMED     -> memory()  -> AWAITING_MEMORY (memory agent)            -> MEMORY_CHECKED
                                        (+ AWAITING_REQUESTER when a feature already exists)
  MEMORY_CHECKED        -> POA's gap analysis and plan (existing stages, memory answer as evidence)
  PLAN_APPROVED         -> handoff() -> the TDRF agent                            -> HANDED_OFF
  HANDED_OFF            -> the other agents report each stage; DELIVERED          -> COMPLETED

Requester questions ("asks") are one mechanism for scope, project, already-existing features and questions other
agents send POA mid-flight. Each answer is recorded with who gave it. Messages go out through a durable outbox:
sent, acknowledged, retried with backoff and the same idempotency key, or raised as an incident.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time

from ..contracts import Decision, DecisionKind, Plan, RequirementSet, Severity, ValidationIssue
from ..store.db import now
from . import config as cfg
from .envelope import COMMANDS, Msg, key_for, new_id, now_iso
from .transport import Delivery, http_send

BACKOFF = [0, 30, 120, 600, 1800]            # seconds before attempt n+1
MAX_ATTEMPTS = 5
WAITING = {"AWAITING_REQUESTER", "AWAITING_MEMORY", "HANDED_OFF"}


class FlowError(Exception):
    pass


class FlowEngine:
    def __init__(self, p, transport=None, clock=None):
        self.p, self.store = p, p.store
        self.transport = transport or http_send
        self.clock = clock or time.time
        self._agents = None
        self._lock = threading.Lock()
        self.arch_http = None                    # httpx.Client for the Architecture Agent (tests inject a mock)
        self.jira_http = None                    # httpx.Client for the Jira agent (tests inject a mock)
        self.memory_http = None                  # httpx.Client for the memory agent's MCP server (tests inject a mock)
        self.jira_read_http = None               # httpx.Client for read-only Jira status tracking (tests inject a mock)
        from .monitor import Monitor
        from .resolver import Resolver
        self.monitor, self.resolver = Monitor(self), Resolver(self)

    # ------------------------------------------------------------------ configuration
    @property
    def agents(self) -> dict:
        if self._agents is None:
            self._agents = cfg.team_agents()
        return self._agents

    def reload(self) -> None:
        self._agents = None

    def enabled(self, rid: str) -> bool:
        return self.p.settings(rid).get("flow") == "team"

    def _settings(self, rid: str, **updates) -> dict:
        s = self.p.settings(rid)
        if updates:
            s.update(updates)
            self.store.put(rid, "run_settings", s)
        return s

    def event(self, rid: str, text: str, actor: str = "flow", data: dict | None = None) -> None:
        self.store.log_event(rid, "flow", actor, text[:1500], data or {})

    def alert(self, rid: str, text: str, to: str = "") -> None:
        """Tell people: always a run event; also the notification webhook when one is configured."""
        self.event(rid, f"alert{' to ' + to if to else ''}: {text}", "flow-monitor")
        url = os.environ.get("POA_NOTIFY_WEBHOOK", "")
        if url:
            import httpx

            def go():
                try:
                    httpx.post(url, json={"text": f"[POA {rid}] {text}" + (f" (for {to})" if to else "")}, timeout=10)
                except Exception:  # noqa: BLE001 - notifications never break the flow
                    pass
            threading.Thread(target=go, daemon=True).start()

    # ------------------------------------------------------------------ requester questions
    def asks(self, rid: str) -> list[dict]:
        return [a for a in (self.p._latest_dict(rid, f"ask:{i}") for i in self._settings(rid).get("asks", [])) if a]

    def open_ask(self, rid: str, blocking_only: bool = True) -> dict | None:
        for a in reversed(self.asks(rid)):
            if a.get("answered") is None and (a.get("blocking") or not blocking_only):
                return a
        return None

    def ask(self, rid: str, kind: str, question: str, options: list[dict], next_status: str, multi: bool = False,
            allow_text: bool = False, blocking: bool = True, meta: dict | None = None) -> dict:
        with self._lock:
            s = self._settings(rid)
            n = len(s.get("asks", [])) + 1
            a = {"id": f"ASK-{n}", "kind": kind, "question": question, "options": options, "multi": multi,
                 "allow_text": allow_text, "next_status": next_status, "blocking": blocking, "meta": meta or {},
                 "created_at": self.clock(), "answered": None, "reminders": 0}
            self.store.put(rid, f"ask:{a['id']}", a)
            self._settings(rid, asks=[*s.get("asks", []), a["id"]])
        if blocking:
            self.store.set_run_status(rid, "AWAITING_REQUESTER", reason=f"{a['id']}: {question}"[:500])
        else:
            self.alert(rid, f"question for the requester ({a['id']}): {question}", "requester")
        self.event(rid, f"asked the requester {a['id']} ({kind}): {question}", "poa", {"ask": a["id"]})
        return a

    def answer(self, rid: str, ask_id: str, choices: list[str] | None, text: str, actor: str) -> dict:
        a = self.p._latest_dict(rid, f"ask:{ask_id}")
        if not a:
            raise FlowError(f"no question {ask_id} on {rid}")
        if a.get("answered") is not None:
            raise FlowError(f"{ask_id} was already answered by {a['answered']['by']}")
        if a["blocking"] and self.store.run(rid)["status"] != "AWAITING_REQUESTER":
            raise FlowError(f"{rid} is not waiting for this answer")
        ids = [o["id"] for o in a["options"]]
        choices = [c for c in dict.fromkeys(choices or [])]
        bad = [c for c in choices if c not in ids]
        if bad:
            raise FlowError(f"unknown option(s) {bad}; choose from {ids}")
        if not a["multi"] and len(choices) > 1:
            raise FlowError("choose one option")
        text = (text or "").strip()
        if not choices and not text and a["kind"] in ("project", "agent_question"):
            raise FlowError("an answer is needed")
        if not choices and text and not a["allow_text"] and a["kind"] not in ("scope", "existing"):
            raise FlowError("choose from the options")
        a["answered"] = {"by": actor, "choices": choices, "text": text, "at": now()}
        self.store.put(rid, f"ask:{ask_id}", a)
        self.p._decide(rid, f"ask:{ask_id}", DecisionKind.ANSWERED, actor,
                       f"{a['question'][:200]} -> {', '.join(choices) or text[:300] or '(none)'}")
        for inc in self.store.incidents_list(rid, "open"):
            if inc["kind"] == "HUMAN_WAIT" and inc["data"].get("ask") == ask_id:
                self.store.incident_update(inc["id"], status="resolved", action=f"answered by {actor}")
        try:
            getattr(self, f"_apply_{a['kind']}")(rid, a, choices, text, actor)
        except FlowError:
            a["answered"] = None                        # refused (e.g. a reason is missing): the person answers again
            self.store.put(rid, f"ask:{ask_id}", a)
            raise
        return a

    def answer_text(self, rid: str, text: str, actor: str) -> dict | None:
        """A free-text answer (an e-mail reply, a Mochi message). Returns the answered question, or None when the text
        could not be matched to its options (the requester is asked again, never guessed for)."""
        a = self.open_ask(rid, blocking_only=False)
        if a is None:
            return None
        choices = parse_choices(text, a)
        if choices is None and not a["allow_text"]:
            self.event(rid, f"could not read an answer to {a['id']} from: {text[:200]}", actor)
            self.alert(rid, f"please answer {a['id']} with the option numbers, e.g. \"1, 3\" or \"all\"", "requester")
            return None
        return self.answer(rid, a["id"], choices or [], text if choices is None else "", actor)

    # ------------------------------------------------------------------ stage: scope
    SCOPE_MIN = 2

    def scope(self, rid: str) -> None:
        reqs = self.store.get(rid, "requirements", RequirementSet)
        items = reqs.analysis.requirements
        d = self._settings(rid).get("scope") or {}
        covered = set(d.get("selected", [])) | set(d.get("parked", [])) | set(d.get("dropped", []))
        new = [r for r in items if r.key not in covered]
        if new and len(items) < int(os.environ.get("POA_SCOPE_MIN", self.SCOPE_MIN)) and not d:
            self._settings(rid, scope={"selected": [r.key for r in items], "parked": [], "dropped": [],
                                       "by": "policy", "at": now(), "note": "a single requirement needs no choice"})
            new = []
        if new:
            opts = [{"id": r.key, "label": r.title, "detail": f"{r.priority.value} · "
                     + (r.source_quotes[0].quote[:140] if r.source_quotes else r.description[:140])} for r in new]
            q = (f"Your request describes {len(new)} things to build. Which should we build now? "
                 "Anything you leave out is kept as parked and can be started later.")
            self.ask(rid, "scope", q, opts, "SCOPE_CONFIRMED", multi=True)
            return
        self._apply_scope_filter(rid)
        self.store.set_run_status(rid, "SCOPE_CONFIRMED", reason=self._scope_line(rid))

    def _scope_line(self, rid: str) -> str:
        d = self._settings(rid).get("scope") or {}
        return f"scope: build {len(d.get('selected', []))}, parked {len(d.get('parked', []))}, dropped {len(d.get('dropped', []))}"

    def _apply_scope(self, rid, a, choices, text, actor) -> None:
        d = self._settings(rid).get("scope") or {"selected": [], "parked": [], "dropped": []}
        if not choices and text and re.search(r"\b(all|everything)\b", text, re.I):
            choices = [o["id"] for o in a["options"]]
        offered = [o["id"] for o in a["options"]]
        d["selected"] = sorted(set(d.get("selected", [])) | set(choices))
        d["parked"] = sorted(set(d.get("parked", [])) | (set(offered) - set(choices)))
        d.update(by=actor, at=now())
        self._settings(rid, scope=d)
        if not d["selected"]:
            self.store.set_run_status(rid, "CANCELLED", actor=actor, reason="the requester chose not to build anything now")
            return
        self._apply_scope_filter(rid)
        self.store.set_run_status(rid, a["next_status"], actor=actor, reason=self._scope_line(rid))

    def _apply_scope_filter(self, rid: str) -> None:
        reqs = self.store.get(rid, "requirements", RequirementSet)
        keep = set((self._settings(rid).get("scope") or {}).get("selected", []))
        items = reqs.analysis.requirements
        if all(r.key in keep for r in items):
            return
        kept = [r for r in items if r.key in keep]
        left = [r.key for r in items if r.key not in keep]
        v = self.store.next_version(rid, "requirements")
        self.store.put(rid, "requirements", reqs.model_copy(update={
            "version": v, "based_on_version": reqs.version,
            "analysis": reqs.analysis.model_copy(update={"requirements": kept}),
            "issues": [*reqs.issues, ValidationIssue(severity=Severity.INFO, code="SCOPE_EXCLUDED",
                                                     message=f"not in scope by the requester's choice: {', '.join(left)}",
                                                     subject="scope", action_taken="kept as parked or dropped")]}))

    # ------------------------------------------------------------------ stage: project
    AUTO_MATCH, AUTO_GAP = .75, .15

    def project(self, rid: str) -> None:
        run, s = self.store.run(rid), self._settings(rid)
        if s.get("project_confirmed"):
            self.store.set_run_status(rid, "PROJECT_CONFIRMED", reason=f"project {run['project_id']}")
            return
        if run["project_root"] or s.get("project_archive") or (run["project_id"] and run["project_id"] != "new-project"):
            self._confirm_project(rid, run["project_id"], "given with the request")
            return
        reqs = self.store.get(rid, "requirements", RequirementSet)
        text = " ".join([run["title"], reqs.analysis.document_summary, *(r.title for r in reqs.analysis.requirements),
                         *(h for r in reqs.analysis.requirements for h in r.search_hints)])
        cands, source = self._find_projects(rid, text, reqs)
        if cands and cands[0]["match"] >= self.AUTO_MATCH and (len(cands) == 1 or cands[0]["match"] - cands[1]["match"] >= self.AUTO_GAP):
            self._confirm_project(rid, cands[0]["project"], f"best match from {source} ({cands[0].get('why') or cands[0]['match']})")
            return
        reg = cfg.projects()
        if not cands:
            cands = [{"project": pid, "match": 0, "why": ""} for pid in reg]
        opts = [{"id": c["project"], "label": c["project"],
                 "detail": (f"match {c['match']:.0%}" if c.get("match") else "") + (f" · {c['why']}" if c.get("why") else "")} for c in cands[:6]]
        opts.append({"id": "new", "label": "A new project", "detail": "nothing exists yet"})
        self.ask(rid, "project", "Which project is this request about?", opts, "PROJECT_CONFIRMED", allow_text=True)

    def _find_projects(self, rid: str, text: str, reqs) -> tuple[list[dict], str]:
        mem = self.agents["memory"]
        if mem.connected:
            msg = self.build(rid, "memory", "question", "PROJECT_LOOKUP",
                             {"find_projects": {"text": text[:4000], "terms": sorted({h for r in reqs.analysis.requirements for h in r.search_hints})[:40]}})
            d = self._deliver(msg)
            for r in d.replies:
                body = r.get("payload", r)
                found = body.get("projects") if isinstance(body, dict) else None
                if isinstance(found, list):
                    return sorted([{"project": str(p.get("project")), "match": float(p.get("match", 0)), "why": str(p.get("why", ""))}
                                   for p in found if isinstance(p, dict) and p.get("project")], key=lambda x: -x["match"]), "the memory agent"
            if not d.ok:
                self.event(rid, f"memory agent could not list projects ({d.error}); using the project register")
        return cfg.match_projects(text), "the project register"

    def _apply_project(self, rid, a, choices, text, actor) -> None:
        pid = choices[0] if choices else text.strip()
        if pid == "new":
            pid = (text.strip() or self.store.run(rid)["title"])
            pid = re.sub(r"[^a-z0-9]+", "-", pid.lower()).strip("-")[:60] or "new-project"
            self._settings(rid, project_new=True)
        self._confirm_project(rid, pid, f"chosen by {actor}", actor)

    def _confirm_project(self, rid: str, pid: str, how: str, actor: str = "poa") -> None:
        self.store.set_run_project(rid, pid)
        reg = cfg.projects().get(pid)
        self._settings(rid, project_confirmed={"project": pid, "how": how, "at": now(),
                                               "repos": reg.repos if reg else [], "product_owner": reg.product_owner if reg else "",
                                               "manager": reg.manager if reg else "", "jira_key": reg.jira_key if reg else "",
                                               "jira_confirmer": reg.jira_confirmer if reg else ""})
        self.store.set_run_status(rid, "PROJECT_CONFIRMED", actor=actor, reason=f"project {pid} ({how})")

    # ------------------------------------------------------------------ stage: memory
    def memory(self, rid: str) -> None:
        s = self._settings(rid)
        if s.get("memory_report") or s.get("memory_degraded"):
            self.store.set_run_status(rid, "MEMORY_CHECKED", reason="memory already checked")
            return
        mem = self.agents["memory"]
        if not mem.connected:
            self._settings(rid, memory_source="poa-scan")
            self.store.set_run_status(rid, "MEMORY_CHECKED", reason="memory agent not connected: POA's own code scan is used")
            return
        if s.get("project_new"):
            self._settings(rid, memory_source="new-project")
            self.store.set_run_status(rid, "MEMORY_CHECKED", reason="a new project: nothing exists yet, so the memory "
                                                                    "agent is not asked")
            return
        reqs = self.store.get(rid, "requirements", RequirementSet)
        p = s.get("project_confirmed") or {}
        pid = p.get("project", self.store.run(rid)["project_id"])
        reg = cfg.projects().get(pid)
        payload = {"project": pid, "repos": p.get("repos", []),
                   # always name the project: without it the memory server answers about the project in its own URL
                   "memory_project": (reg.memory_project if reg else "") or pid,
                   "features": [{"key": r.key, "title": r.title, "description": r.description, "search_hints": r.search_hints}
                                for r in reqs.analysis.requirements]}
        attempt = (s.get("memory_request") or {}).get("attempt", 0) + 1
        msg = self.build(rid, "memory", "question", "MEMORY_CHECK", payload, key_parts=("memory-check", attempt))
        self._settings(rid, memory_request={"message_id": msg.message_id, "sent_at": self.clock(), "attempt": attempt})
        self.store.set_run_status(rid, "AWAITING_MEMORY", reason=f"asked the memory agent about {len(payload['features'])} feature(s)")
        self._queue(msg)
        self.dispatch(rid)

    def on_memory_result(self, rid: str, payload: dict, sender: str) -> None:
        if self.store.run(rid)["status"] != "AWAITING_MEMORY":
            self.event(rid, "memory answer arrived after the run moved on; stored only")
            self.store.put(rid, "memory_report", payload)
            return
        feats = payload.get("features") or payload.get("results") or []
        report = {"features": [f for f in feats if isinstance(f, dict)], "revision": payload.get("revision", ""),
                  "from": sender, "at": now()}
        self.store.put(rid, "memory_report", report)
        self._settings(rid, memory_report=True)
        for inc in self.store.incidents_list(rid, "open"):
            if inc["kind"] == "TIMEOUT" and inc["agent"] == "memory":
                self.store.incident_update(inc["id"], status="resolved", action="the memory agent answered")
        # "Partly" counts like "Yes" here (the memory agent's advice): the requester decides what still changes
        exists = [f for f in report["features"] if str(f.get("status", "")).lower() in ("exists", "partial")]
        if exists:
            opts = [{"id": str(f.get("key") or f.get("feature")), "label": str(f.get("key") or f.get("feature")),
                     "detail": ("already exists" if str(f.get("status")).lower() == "exists" else "partly exists")
                               + (" in " + ", ".join(map(str, f.get("where", [])[:3])) if f.get("where") else "")}
                    for f in exists]
            self.ask(rid, "existing", "Some of this already exists. Select the ones we should still change; the others "
                                      "are kept as they are.", opts, "MEMORY_CHECKED", multi=True)
            return
        self.store.set_run_status(rid, "MEMORY_CHECKED", reason=self._memory_line(report))

    @staticmethod
    def _memory_line(report: dict) -> str:
        c: dict[str, int] = {}
        for f in report.get("features", []):
            k = str(f.get("status", "unknown")).lower()
            c[k] = c.get(k, 0) + 1
        return "memory agent: " + (", ".join(f"{v} {k}" for k, v in sorted(c.items())) or "no features")

    def _apply_existing(self, rid, a, choices, text, actor) -> None:
        keep_as_is = [o["id"] for o in a["options"] if o["id"] not in choices]
        if keep_as_is:
            d = self._settings(rid).get("scope") or {"selected": [], "parked": [], "dropped": []}
            d["selected"] = [k for k in d.get("selected", []) if k not in keep_as_is]
            d["dropped"] = sorted(set(d.get("dropped", [])) | set(keep_as_is))
            self._settings(rid, scope=d)
            self._apply_scope_filter(rid)
            if not d["selected"]:
                self.store.set_run_status(rid, "CANCELLED", actor=actor, reason="everything requested already exists")
                return
        self.store.set_run_status(rid, "MEMORY_CHECKED", actor=actor,
                                  reason=f"existing features kept as they are: {', '.join(keep_as_is) or 'none'}")

    def on_memory_reindexed(self, body: dict) -> dict:
        """The memory agent re-indexed a project ({"project", "branch", "commit", "previous_commit", "at", ...}).
        Open requests on that project whose memory check used an older commit are marked, so people know POA's
        "what already exists" answer may be out of date; nothing is re-run automatically."""
        project, commit = str(body.get("project", "")), str(body.get("commit", ""))
        if not project or not commit:
            raise FlowError("a re-index notice needs project and commit")
        reg, marked = cfg.projects(), []
        for r in self.store.runs():
            if r["status"] in ("COMPLETED", "CANCELLED", "FAILED"):
                continue
            s = self.p.settings(r["id"])
            if s.get("flow") != "team":
                continue
            pid = (s.get("project_confirmed") or {}).get("project") or r["project_id"]
            if ((reg.get(pid).memory_project if reg.get(pid) else "") or pid) != project:
                continue
            rev = str((self.p._latest_dict(r["id"], "memory_report") or {}).get("revision", ""))
            if not rev or commit in rev:
                continue
            self._settings(r["id"], memory_graph_changed={"from": rev, "to": commit, "branch": body.get("branch", ""),
                                                          "at": body.get("at", now())})
            self.event(r["id"], f"the memory graph of {project} was updated ({rev} -> {commit}) after this request was "
                                "checked; the 'already exists' answer may be out of date", "memory")
            marked.append(r["id"])
        return {"project": project, "commit": commit, "requests_marked": marked}

    def memory_fallback(self, rid: str, why: str) -> None:
        if self.store.run(rid)["status"] != "AWAITING_MEMORY":
            return
        self._settings(rid, memory_degraded=True, memory_source="poa-scan")
        self.store.set_run_status(rid, "MEMORY_CHECKED", reason=f"{why}: continuing with POA's own code scan; "
                                                                "the plan will need a person's approval")

    def memory_context(self, rid: str) -> str:
        """The memory agent's answer as text for gap analysis (empty when it was not used)."""
        rep = self.p._latest_dict(rid, "memory_report")
        if not rep:
            return ""
        lines = [f"Memory agent answer (revision {rep.get('revision') or 'unknown'}):"]
        for f in rep.get("features", []):
            unc = f"; unconfirmed (check before relying on it): {', '.join(map(str, f['unconfirmed']))}" if f.get("unconfirmed") else ""
            lines.append(f"- {f.get('key') or f.get('feature')}: {f.get('status')}; where: {', '.join(map(str, f.get('where', [])))}; "
                         f"tests: {', '.join(map(str, f.get('tests', [])))}{unc}; {f.get('notes', '')}")
        return "\n".join(lines)

    # ------------------------------------------------------------------ stage: hand-off to the TDRF agent
    def handoff(self, rid: str) -> None:
        run, s = self.store.run(rid), self._settings(rid)
        plan = self.store.get(rid, "plan", Plan)
        reqs = self.store.get(rid, "requirements", RequirementSet)
        proj = s.get("project_confirmed") or {}
        requester = s.get("requester", "")
        owner = proj.get("product_owner", "")
        if not requester and not owner:
            self.monitor.raise_(rid, "ASSIGNMENT", "error", "no requester and no product owner for "
                                f"{run['project_id']}: the TDRF agent cannot assign it", dedupe=f"{rid}:assignment")
        try:
            ranked = {t["key"]: t for t in self.p.hub.invoke("prioritizer", {"run_id": rid}, caller="poa:flow")["tasks"]}
        except Exception:  # noqa: BLE001 - priorities are advisory
            ranked = {}
        where = {}
        for f in (self.p._latest_dict(rid, "memory_report") or {}).get("features", []):
            where[str(f.get("key") or f.get("feature"))] = [str(w) for w in f.get("where", [])]
        gap = self.p._latest_dict(rid, "gap") or {}
        known = {str(e.get("path", "")).strip("/") for e in gap.get("evidence", []) if e.get("path")}
        tasks = []
        for t in sorted(plan.draft.tasks, key=lambda t: -(ranked.get(t.key, {}).get("score") or 0)):
            # lock real code only: the memory agent's findings, and the planner's file hints only where the file is
            # known to exist (without a code index the planner guesses paths, and two guesses never match)
            found = [w for k in t.requirement_keys for w in where.get(k, [])]
            hints = [h for h in t.files_hint if h.strip("/") in known]
            res = sorted({f"{run['project_id']}/{a}" for w in [*found, *hints] if (a := code_area(w))})
            blocked = sorted({holder for r in res if (holder := self.store.lock_claim(r, rid)) != rid})
            tasks.append({"key": t.key, "title": t.title, "type": t.type.value, "description": t.description,
                          "requirement_keys": t.requirement_keys, "depends_on": t.depends_on,
                          "priority": ranked.get(t.key, {}).get("score"), "code_areas": res, "blocked_by_requests": blocked})
        payload = {
            "title": run["title"], "project": proj or {"project": run["project_id"]},
            "requester": requester, "fallback_owner": owner, "channel": s.get("channel", ""),
            "scope": s.get("scope") or {}, "memory": {"source": s.get("memory_source", "memory-agent"),
                                                      "degraded": bool(s.get("memory_degraded"))},
            "requirements": [{"key": r.key, "title": r.title, "priority": r.priority.value, "description": r.description,
                              "acceptance_criteria": [c.statement for c in r.acceptance_criteria]} for r in reqs.analysis.requirements],
            "impact": [{"requirement": f.get("requirement_key"), "classification": f.get("classification"),
                        "required_changes": f.get("required_changes"), "impacts": f.get("impacts")}
                       for f in (gap.get("analysis") or {}).get("findings", [])],
            "tasks": tasks,
            "links": {"architecture_brief": f"/api/runs/{rid}/handoff/architecture.md", "readback": f"/api/runs/{rid}/handoff/readback.md",
                      "report": f"/api/runs/{rid}/report"}}
        msg = self.build(rid, "tdrf", "handoff", "PLANNED", payload, key_parts=("handoff", plan.version))
        blockers = sorted({b for t in tasks for b in t["blocked_by_requests"]})
        self._settings(rid, pipeline_stage="PLANNED", stage_times={"PLANNED": self.clock()},
                       code_areas=sorted({a for t in tasks for a in t["code_areas"]}), blocked_by=blockers)
        if blockers:
            shared = sorted({a for t in tasks if t["blocked_by_requests"] for a in t["code_areas"]})
            self.event(rid, f"waits on {', '.join(blockers)}: {len(shared)} code area(s) are locked by that request "
                            f"({', '.join(shared[:5])}{' …' if len(shared) > 5 else ''}); the tasks on them wait until it "
                            "is delivered or cancelled")
        self.store.set_run_status(rid, "HANDED_OFF", reason=f"plan v{plan.version} handed to the TDRF agent: {len(tasks)} task(s)")
        self._queue(msg)
        self.dispatch(rid)
        if not self.agents["tdrf"].connected:
            self.start_architecture(rid, why="the TDRF agent is not connected yet, so POA starts the architecture run itself")

    # ------------------------------------------------------------------ the Architecture Agent (its own REST API)
    def arch_driven_by_poa(self) -> bool:
        a = self.agents["architecture"]
        return a.connected and a.protocol == "architecture-api" and a.driver == "poa"

    def start_architecture(self, rid: str, retry: bool = False, why: str = "") -> bool:
        """Send the request to the Architecture Agent (POST /api/tdrf/request). The same request_id on every attempt,
        so a retry never makes a second run."""
        if not self.arch_driven_by_poa() or self.store.run(rid)["status"] != "HANDED_OFF":
            return False
        s = self._settings(rid)
        arch = s.get("arch") or {}
        if (arch.get("session_id") or arch.get("requested")) and not retry:
            return False
        from .architecture import build_request
        body = build_request(self, rid)
        attempt = arch.get("attempts", 0) + 1
        self._settings(rid, arch={**arch, "request_id": body["request_id"], "requested": True, "attempts": attempt,
                                   "started_at": self.clock(), "done": False})
        msg = self.build(rid, "architecture", "handoff", "ARCH_REQUEST", {"request": body}, key_parts=("arch-request", attempt))
        self._queue(msg)
        self.event(rid, f"architecture run requested (attempt {attempt})" + (f": {why}" if why else ""), "poa")
        self.dispatch(rid)
        return True

    def poll_architecture(self, only: str = "", now_: bool = False) -> int:
        """Poll open architecture runs: every POLL_SECONDS, or every WEBHOOK_POLL_SECONDS once the agent notifies POA.
        `only` + `now_`: poll one run at once (a notification arrived)."""
        a = self.agents["architecture"]
        if not (a.connected and a.protocol == "architecture-api"):
            return 0
        from .architecture import FEEDBACK_RESEND_S, POLL_SECONDS, WEBHOOK_POLL_SECONDS, ArchitectureAPI
        api, n = ArchitectureAPI(a, self.arch_http), 0
        for r in ([self.store.run(only)] if only else self.store.runs()):
            if r["status"] != "HANDED_OFF":
                continue
            s = self.p.settings(r["id"])
            arch = s.get("arch") or {}
            if s.get("flow") != "team" or not arch.get("session_id") or arch.get("done"):
                continue
            every = WEBHOOK_POLL_SECONDS if arch.get("notified") else POLL_SECONDS
            if not now_ and self.clock() - arch.get("polled_at", 0) < every:
                continue
            self._settings(r["id"], arch={**arch, "polled_at": self.clock()})
            for m in api.poll(r["id"], arch, self):
                self.receive(m, via="architecture")
                n += 1
            fb = (self._settings(r["id"]).get("arch") or {}).get("feedback") or {}
            if fb and self.clock() - fb.get("sent_at", 0) > FEEDBACK_RESEND_S:
                self._feedback_overdue(r["id"], fb)
        return n

    def on_arch_notification(self, body: dict) -> dict:
        """The Architecture Agent's own notification (architecture.status_changed / approval_recorded). Only a
        wake-up: POA polls the run's result at once and never trusts the notification's content."""
        sid, req = str(body.get("session_id", "")), str(body.get("request_id", ""))
        rid = ""
        for r in self.store.runs():
            arch = self.p.settings(r["id"]).get("arch") or {}
            if (sid and arch.get("session_id") == sid) or (req and (arch.get("request_id") == req or r["id"] == req)):
                rid = r["id"]
                break
        if not rid:
            raise FlowError(f"no request for architecture session {sid or req or '?'}")
        arch = self._settings(rid).get("arch") or {}
        self._settings(rid, arch={**arch, "notified": True})
        ver = f", version {body['document_version']}" if body.get("document_version") else ""
        self.event(rid, f"Architecture Agent: {body.get('type', 'notification')} ({body.get('status', '')}{ver})", "architecture")
        return {"request_id": rid, "messages": self.poll_architecture(only=rid, now_=True)}

    def on_arch_drafted(self, rid: str, payload: dict) -> None:
        """A document version arrived (1 = first, 2+ = a revision after requested changes). Each version needs the
        manager's approval again: the agent's gate goes back to pending_approval with every new version."""
        s = self._settings(rid)
        arch = s.get("arch") or {}
        version = int(payload.get("version") or 1)
        have = arch.get("doc_version") or (1 if arch.get("document_stored") else 0)
        upd = {**arch, "document_stored": True, "doc_version": max(version, have), "drafted": payload}
        if version > have and arch.get("feedback"):
            upd["feedback"] = None                                       # the requested changes arrived
        self._settings(rid, arch=upd)
        if arch.get("approved") or version < have:
            return
        if (payload.get("gate") or {}).get("state") == "approved":
            return                                                       # ARCH_APPROVED follows in the same poll
        for x in self.asks(rid):                                         # an older version's question is out of date
            if x["kind"] == "arch_approval" and x.get("answered") is None and x["meta"].get("version", 1) < version:
                x["answered"] = {"by": f"superseded by document version {version}", "choices": [], "text": "", "at": now()}
                self.store.put(rid, f"ask:{x['id']}", x)
        if any(x["kind"] == "arch_approval" and x["meta"].get("version", 1) == version for x in self.asks(rid)):
            return
        if version > 1:
            for inc in self.store.incidents_list(rid, "open"):
                if inc["kind"] == "ARCH_CHANGES":
                    self.store.incident_update(inc["id"], status="resolved", action=f"revised document version {version} arrived")
        proj = s.get("project_confirmed") or {}
        who = proj.get("manager") or "the manager"
        std = payload.get("standards") or {}
        detail = (f"{std.get('met')}/{std.get('total')} standards met, {std.get('exception') or 0} exceptions"
                  if std.get("total") else "")
        what = "is ready" if version == 1 else f"was revised (version {version})"
        self.ask(rid, "arch_approval", f"The architecture for {self.store.run(rid)['title']} {what}. Approve it so the "
                                       "Jira agent can create the tasks?",
                 [{"id": "approve", "label": "Approve the architecture", "detail": detail},
                  {"id": "changes", "label": "Ask for changes", "detail": "say what should change; the agent revises it"},
                  {"id": "reject", "label": "Reject it", "detail": "say why; nothing goes to Jira"}],
                 "", allow_text=True, blocking=False,
                 meta={"for": who, "session_id": payload.get("session_id", ""), "document": payload.get("document", ""),
                       "ui": payload.get("ui", ""), "version": version})
        self.alert(rid, f"architecture {what}, waiting for approval: {payload.get('document') or 'see POA'}", who)

    def _apply_arch_approval(self, rid, a, choices, text, actor) -> None:
        """The manager's decision is recorded in the Architecture Agent's gate; changes also go to the agent, which
        revises the document in the same session."""
        text = (text or "").strip()
        if choices == ["approve"]:
            decision = "approved"
        elif "reject" in choices and "approve" not in choices:
            decision = "rejected"
        elif ("changes" in choices or (text and not choices)) and "approve" not in choices:
            decision = "changes_requested"
        else:
            raise FlowError("choose one: approve, ask for changes, or reject")
        if decision != "approved" and not text:
            raise FlowError("say what should change, or why it is rejected")
        sid, version = a["meta"].get("session_id", ""), a["meta"].get("version", 1)
        if sid:
            self.send(rid, "architecture", "answer", "ARCH_DECISION",
                      {"session_id": sid, "decision": decision, "approver": actor, "role": "manager", "comment": text},
                      key_parts=("arch-decision", sid, version, decision))
        if decision == "approved":
            self.dispatch(rid)
            self._record_stage(rid, "ARCH_APPROVED", {"approved_by": actor, "version": version})
            self.forward_architecture(rid)
            return
        agent = self.agents["architecture"]
        if decision == "changes_requested" and sid:
            fb = {"text": f"Manager feedback: {text}", "sent_at": self.clock(), "by": actor, "version": version, "resent": 0}
            self.send(rid, "architecture", "answer", "ARCH_FEEDBACK", {"session_id": sid, "text": fb["text"]},
                      key_parts=("arch-feedback", sid, version, 0))
            self._settings(rid, arch={**(self._settings(rid).get("arch") or {}), "feedback": fb})
        self.dispatch(rid)
        verb = "rejected the architecture" if decision == "rejected" else "asked for changes to the architecture"
        self.monitor.raise_(rid, "ARCH_CHANGES", "error", f"{actor} {verb}: {text}",
                            agent="architecture", dedupe=f"{rid}:archchanges:{a['id']}",
                            data={"ask": a["id"], "ui": a["meta"].get("ui", ""), "decision": decision})
        if decision == "changes_requested":
            after = (" The Architecture Agent revises the document; a developer may need to answer its questions there "
                     + a["meta"].get("ui", "")).rstrip()
        else:
            after = " Nothing goes to Jira."
        self.alert(rid, f"{actor} {verb}: {text}.{after}", f"{agent.name} owner {agent.owner}".strip())

    def _feedback_overdue(self, rid: str, fb: dict) -> None:
        """No new document version 15 minutes after the feedback: send it once more (the agent's advice), then raise."""
        arch = self._settings(rid).get("arch") or {}
        if fb.get("resent", 0) < 1:
            self.send(rid, "architecture", "answer", "ARCH_FEEDBACK", {"session_id": arch["session_id"], "text": fb["text"]},
                      key_parts=("arch-feedback", arch["session_id"], fb["version"], 1))
            self._settings(rid, arch={**arch, "feedback": {**fb, "resent": 1, "sent_at": self.clock()}})
            self.event(rid, "no revised architecture 15 minutes after the feedback: sent it once more", "poa")
            self.dispatch(rid)
            return
        self._settings(rid, arch={**arch, "feedback": None})
        self.monitor.raise_(rid, "STALLED", "error", "the Architecture Agent did not revise the document after the "
                            "manager's feedback was sent twice", agent="architecture", dedupe=f"{rid}:archfb:{fb['version']}")

    # ------------------------------------------------------------------ the Jira agent (its own REST API)
    def on_jira_chat(self, rid: str, p: dict) -> None:
        """A new state of the Jira agent's chat: record tickets, put its question to a person, or finish the stage."""
        s = self._settings(rid)
        prev = s.get("jira") or {}
        if prev.get("done"):
            return
        state = {**prev, "chat_id": p["chat_id"], "title": p.get("title", ""), "tickets": p.get("tickets"),
                 "created": p.get("created", []), "turns": p.get("turns", 0), "updated_at": p.get("updated_at", "")}
        self._settings(rid, jira=state)
        # a question POA asked for an earlier turn was answered somewhere else (the Jira agent's own UI)
        for x in self.asks(rid):
            if x["kind"] == "jira_confirm" and x.get("answered") is None and x["meta"].get("turn", 0) < p.get("turns", 0):
                x["answered"] = {"by": "the Jira agent's own screen", "choices": [], "text": "", "at": now()}
                self.store.put(rid, f"ask:{x['id']}", x)
        if p.get("asking"):
            if any(x["kind"] == "jira_confirm" and x["meta"].get("turn") == p.get("turns") for x in self.asks(rid)):
                return                                                   # already asked for this turn
            proj = s.get("project_confirmed") or {}
            reg = cfg.projects().get(proj.get("project", ""))
            # who confirms tickets is not settled on the Jira side yet: set per project (jira_confirmer), never assumed
            who = ((reg.jira_confirmer if reg else "") or proj.get("jira_confirmer") or proj.get("product_owner")
                   or s.get("requester") or "the product owner")
            done = ", ".join(c["key"] for c in p.get("created", []) if c.get("key"))
            waiting = p.get("waiting_for") or "confirmation"
            opts = ([{"id": "yes", "label": "Yes, create it"}, {"id": "no", "label": "No, skip it"}]
                    if waiting == "confirmation" else [])                # project / clarification: the person writes it
            self.ask(rid, "jira_confirm", "The Jira agent asks: " + p.get("last_agent", "")[-1500:], opts,
                     "", allow_text=True, blocking=False,
                     meta={"for": who, "chat_id": p["chat_id"], "turn": p.get("turns", 0), "created_so_far": done,
                           "waiting_for": waiting, "ticket_preview": p.get("ticket_preview")})
            return
        if p.get("created"):
            keys = [c["key"] for c in p["created"] if c.get("key")]
            self._settings(rid, jira={**state, "done": True})
            self._record_stage(rid, "JIRA_CREATED", {"tickets": keys})
            self.send(rid, "git", "handoff", "JIRA_CREATED",
                      {"tdrf_id": s.get("tdrf_id", ""), "tickets": p["created"], "project": s.get("project_confirmed") or {},
                       "architecture_session": (s.get("arch") or {}).get("session_id", "")},
                      key_parts=("jira-to-git", p["chat_id"]))
            self.event(rid, f"Jira tickets created: {', '.join(keys)}; handed to the Git agent", "jira")
            self.dispatch(rid)

    def _apply_jira_confirm(self, rid, a, choices, text, actor) -> None:
        """Only a person's own answer is sent: the Jira agent creates a ticket only on that yes."""
        reply = text or ("yes" if "yes" in choices else "no" if "no" in choices else "")
        if not reply:
            raise FlowError("answer yes or no, or write what to change")
        mid = self.send(rid, "jira", "answer", "", {"chat_id": a["meta"]["chat_id"], "text": reply, "by": actor},
                        reply_to="", key_parts=("jira-answer", a["id"], self.clock()))
        self.dispatch(rid)
        m = self.store.msg_get(mid) or {}
        if m.get("status") != "acked":
            # never resent automatically: a resent "yes" could confirm the NEXT ticket. The person answers again.
            if m.get("status") == "pending":
                self.store.msg_update(mid, status="failed", last_error=m.get("last_error") or "not delivered")
            a["answered"] = None
            self.store.put(rid, f"ask:{a['id']}", a)
            raise FlowError(f"the Jira agent did not take the answer ({m.get('last_error') or 'not delivered'}); "
                            "check the ticket links, then answer again")
        self.event(rid, f"{actor} answered the Jira agent: {reply[:200]}", actor)

    def on_jira_notification(self, body: dict) -> dict:
        """The Jira agent's push after a turn ({poa_session, jira_session, waiting_for, ticket_preview, reply}). Only a
        wake-up: POA reads the chat itself (GET /api/sessions/{id}) and never acts on the push's content."""
        poa_session, chat = str(body.get("poa_session", "")), str(body.get("jira_session", ""))
        rid = ""
        for r in self.store.runs():
            j = self.p.settings(r["id"]).get("jira") or {}
            if (chat and j.get("chat_id") == chat) or (poa_session and r["id"] == poa_session):
                rid = r["id"]
                break
        if not rid:
            raise FlowError(f"no request for Jira session {chat or poa_session or '?'}")
        j = self._settings(rid).get("jira") or {}
        self._settings(rid, jira={**j, "notified": True, **({"chat_id": chat} if chat and not j.get("chat_id") else {})})
        self.event(rid, f"Jira agent: a new turn ({body.get('waiting_for') or 'nothing asked'})", "jira")
        return {"request_id": rid, "messages": self.poll_jira(only=rid, now_=True)}

    def poll_jira(self, only: str = "", now_: bool = False) -> int:
        a = self.agents["jira"]
        if not (a.connected and a.protocol == "jira-api"):
            return 0
        from .jira_agent import POLL_SECONDS, PUSH_POLL_SECONDS, JiraAgentAPI
        api, n = JiraAgentAPI(a, self.jira_http), 0
        for r in ([self.store.run(only)] if only else self.store.runs()):
            if r["status"] != "HANDED_OFF":
                continue
            s = self.p.settings(r["id"])
            j = s.get("jira") or {}
            if s.get("flow") != "team" or not j.get("chat_id") or j.get("done"):
                continue
            every = PUSH_POLL_SECONDS if j.get("notified") else POLL_SECONDS
            if not now_ and self.clock() - j.get("polled_at", 0) < every:
                continue
            self._settings(r["id"], jira={**j, "polled_at": self.clock()})
            m = api.poll(r["id"], j["chat_id"])
            if m and m["payload"].get("turns", 0) != j.get("turns"):
                self.receive(m, via="jira")
                n += 1
        return n

    def read_jira_statuses(self, only: str = "", now_: bool = False) -> int:
        """Read-only: follow the status of the tickets the Jira agent created (poa/flow/jira_status.py). POA never
        writes to Jira; a change is recorded on the request, and nothing in the pipeline moves because of it."""
        from . import jira_status
        if not jira_status.configured():
            return 0
        reader, n = jira_status.JiraReader(self.jira_read_http), 0
        for r in ([self.store.run(only)] if only else self.store.runs()):
            if r["status"] not in ("HANDED_OFF", "COMPLETED"):
                continue
            s = self.p.settings(r["id"])
            keys = [c.get("key") for c in (s.get("jira") or {}).get("created") or [] if c.get("key")]
            old = s.get("jira_status") or {}
            if s.get("flow") != "team" or not keys:
                continue
            if r["status"] == "COMPLETED" and old.get("_final"):
                continue
            if not now_ and self.clock() - old.get("_read_at", 0) < jira_status.every_seconds():
                continue
            try:
                got = reader.statuses(keys)
            except Exception as e:  # noqa: BLE001 - status tracking is advisory
                self._settings(r["id"], jira_status={**old, "_read_at": self.clock(), "_error": f"{type(e).__name__}: {e}"[:200]})
                continue
            changes = [f"{k}: {(old.get(k) or {}).get('status') or 'new'} -> {v['status']}"
                       for k, v in got.items() if (old.get(k) or {}).get("status") != v["status"]]
            new = {**{k: v for k, v in old.items() if not k.startswith("_")}, **got, "_read_at": self.clock(), "_error": "",
                   "_final": r["status"] == "COMPLETED"}
            missing = [k for k in keys if k not in got]
            if missing:
                new["_missing"] = missing
            self._settings(r["id"], jira_status=new)
            if changes:
                done = sum(1 for k in keys if (got.get(k) or old.get(k) or {}).get("category") == "done")
                self.event(r["id"], f"Jira (read only): {'; '.join(changes)[:400]} · {done} of {len(keys)} done", "jira")
                n += 1
        return n

    def _record_stage(self, rid: str, stage: str, payload: dict) -> None:
        m = Msg(message_id=new_id(), request_id=rid, sender="poa", receiver="poa", type="result", stage=stage, payload=payload)
        self.monitor.stage_event(rid, m)

    def forward_architecture(self, rid: str) -> None:
        """The approved architecture goes to the Jira agent (queued until it is connected)."""
        s = self._settings(rid)
        arch = s.get("arch") or {}
        if arch.get("forwarded"):
            return
        doc = self.p._latest_dict(rid, "architecture_doc") or {}
        reqs = self.store.get(rid, "requirements", RequirementSet)
        self.send(rid, "jira", "handoff", "ARCH_APPROVED",
                  {"tdrf_id": s.get("tdrf_id", ""), "project": s.get("project_confirmed") or {}, "requester": s.get("requester", ""),
                   "architecture": doc.get("document") or {}, "architecture_session": arch.get("session_id", ""),
                   "requirements": [{"key": r.key, "title": r.title, "priority": r.priority.value} for r in reqs.analysis.requirements]},
                  key_parts=("arch-to-jira", arch.get("session_id", "")))
        self._settings(rid, arch={**arch, "approved": True, "forwarded": True, "done": True})
        for x in self.asks(rid):
            if x["kind"] == "arch_approval" and x.get("answered") is None:
                x["answered"] = {"by": "architecture gate", "choices": ["approve"], "text": "", "at": now()}
                self.store.put(rid, f"ask:{x['id']}", x)
        self.event(rid, "approved architecture sent to the Jira agent", "poa")
        self.dispatch(rid)

    # ------------------------------------------------------------------ messages out
    def build(self, rid: str, to: str, type_: str, stage: str, payload: dict, task_key: str = "", reply_to: str = "",
              key_parts: tuple = ()) -> Msg:
        s = self._settings(rid)
        seq = int(s.get("seq_out", 0)) + 1
        self._settings(rid, seq_out=seq)
        key = key_for(rid, to, type_, stage, task_key, *(key_parts or (json.dumps(payload, sort_keys=True, default=str),)))
        return Msg(message_id=new_id(), request_id=rid, tdrf_id=s.get("tdrf_id", ""), task_key=task_key,
                   sender="poa", receiver=to, type=type_, stage=stage, seq=seq, idempotency_key=key, reply_to=reply_to,
                   sent_at=now_iso(), payload=payload)

    def _queue(self, msg: Msg) -> bool:
        return self.store.msg_add({"id": msg.message_id, "run_id": msg.request_id, "direction": "out", "sender": "poa",
                                   "receiver": msg.receiver, "type": msg.type, "stage": msg.stage, "task_key": msg.task_key,
                                   "seq": msg.seq, "idempotency_key": msg.idempotency_key, "reply_to": msg.reply_to,
                                   "payload": msg.wire(), "status": "pending", "attempts": 0, "next_at": 0.0, "last_error": ""})

    def send(self, rid: str, to: str, type_: str, stage: str, payload: dict, task_key: str = "", reply_to: str = "",
             key_parts: tuple = ()) -> str:
        msg = self.build(rid, to, type_, stage, payload, task_key, reply_to, key_parts)
        self._queue(msg)
        return msg.message_id

    def _deliver(self, msg: Msg) -> Delivery:
        """One synchronous call, not through the outbox (used for quick lookups); logged both ways."""
        agent = self.agents[msg.receiver]
        self._queue(msg)
        d = self._send_to(agent, msg.wire())
        self.store.msg_update(msg.message_id, status="acked" if d.ok else "failed", attempts=1, last_error=d.error)
        for r in d.replies:
            self.receive(r, via=msg.receiver, process=False)
        return d

    def dispatch(self, rid: str | None = None, limit: int = 50) -> int:
        """Send what is due. Safe to call from several places at once (each message is claimed first)."""
        sent = 0
        for m in self.store.msg_list(rid, status="pending", direction="out", limit=limit):
            if m["next_at"] > self.clock() or not self.store.msg_claim(m["id"], m["attempts"]):
                continue
            agent = self.agents.get(m["receiver"])
            if agent is None or not agent.connected:
                self.store.msg_update(m["id"], attempts=m["attempts"], next_at=self.clock() + 300,
                                      last_error="agent not connected yet")
                self.monitor.raise_(m["run_id"], "NOT_CONNECTED", "warning",
                                    f"{m['receiver']} is not connected yet; its message is queued",
                                    agent=m["receiver"], dedupe=f"{m['run_id']}:notconn:{m['receiver']}")
                continue
            d = self._send_to(agent, m["payload"])
            n = m["attempts"] + 1
            if d.ok:
                sent += 1
                self.store.msg_update(m["id"], status="acked", last_error="")
                for inc in self.store.incidents_list(m["run_id"], "open"):
                    if inc["agent"] == m["receiver"] and inc["kind"] in ("NOT_CONNECTED", "DELIVERY_FAILED"):
                        self.store.incident_update(inc["id"], status="resolved", action="delivered")
                for r in d.replies:
                    self.receive(r, via=m["receiver"])
            elif d.temporary and n < MAX_ATTEMPTS:
                self.store.msg_update(m["id"], next_at=self.clock() + BACKOFF[n], last_error=d.error)
            else:
                self.store.msg_update(m["id"], status="failed", last_error=d.error)
                kind = "DELIVERY_FAILED" if d.temporary else "AGENT_REJECTED"
                self.monitor.raise_(m["run_id"], kind, "error", f"{m['receiver']}: {d.error} after {n} attempt(s)",
                                    agent=m["receiver"], task_key=m["task_key"], dedupe=f"{m['run_id']}:{kind}:{m['id']}",
                                    data={"message_id": m["id"], "status": d.status})
        return sent

    def _send_to(self, agent, wire: dict) -> Delivery:
        if agent.protocol == "architecture-api":
            from .architecture import ArchitectureAPI
            return ArchitectureAPI(agent, self.arch_http).send(wire)
        if agent.protocol == "memory-mcp":
            from .memory_mcp import MemoryMCP
            return MemoryMCP(agent, self.memory_http).send(wire)
        if agent.protocol == "jira-api":
            from .jira_agent import JiraAgentAPI
            return JiraAgentAPI(agent, self.jira_http).send(wire)
        return self.transport(agent, wire)

    def command(self, rid: str, to: str, action: str, task_key: str = "", reason: str = "", actor: str = "poa") -> str:
        if action not in COMMANDS:
            raise FlowError(f"command must be one of {COMMANDS}")
        if to not in self.agents:
            raise FlowError(f"unknown agent {to}")
        mid = self.send(rid, to, "command", "", {"action": action, "reason": reason, "by": actor}, task_key=task_key,
                        key_parts=("command", action, task_key, self.clock()))
        self.event(rid, f"command {action} to {to}{' for ' + task_key if task_key else ''}: {reason}", actor)
        self.dispatch(rid)
        return mid

    # ------------------------------------------------------------------ messages in
    def receive(self, wire: dict, via: str | None = None, process: bool = True) -> dict:
        try:
            msg = Msg.model_validate(wire)
        except ValueError as e:
            raise FlowError(f"not a poa.msg/v1 message: {str(e)[:300]}")
        if via and msg.sender != via:
            raise FlowError(f"message says it is from {msg.sender} but was sent by {via}")
        if msg.sender != "poa" and msg.sender not in self.agents:
            raise FlowError(f"unknown sender {msg.sender}")
        try:
            run = self.store.run(msg.request_id)
        except Exception:
            raise FlowError(f"unknown request {msg.request_id}")
        rid = run["id"]
        key = msg.idempotency_key or key_for(msg.message_id, json.dumps(msg.payload, sort_keys=True, default=str))
        mid = msg.message_id or new_id()
        if not self.store.msg_add({"id": mid if not self.store.msg_get(mid) else new_id(), "run_id": rid, "direction": "in",
                                   "sender": msg.sender, "receiver": msg.receiver, "type": msg.type, "stage": msg.stage,
                                   "task_key": msg.task_key, "seq": msg.seq, "idempotency_key": key, "reply_to": msg.reply_to,
                                   "payload": msg.wire(), "status": "received", "attempts": 0, "next_at": 0.0, "last_error": ""}):
            return {"accepted": True, "duplicate": True}
        s = self._settings(rid)
        last = (s.get("seq_in") or {}).get(msg.sender, 0)
        if msg.seq and msg.seq <= last:
            self.monitor.raise_(rid, "OUT_OF_ORDER", "warning", f"{msg.sender} message seq {msg.seq} after {last}",
                                agent=msg.sender, dedupe=f"{rid}:ooo:{msg.sender}:{msg.seq}")
        if msg.seq > last:
            self._settings(rid, seq_in={**(s.get("seq_in") or {}), msg.sender: msg.seq})
        if msg.tdrf_id and not s.get("tdrf_id"):
            self._settings(rid, tdrf_id=msg.tdrf_id)
        if process:
            self._route(rid, msg)
        return {"accepted": True, "duplicate": False}

    def _route(self, rid: str, msg: Msg) -> None:
        t = msg.type
        if t == "ack":
            if msg.reply_to and (m := self.store.msg_get(msg.reply_to)) and m["direction"] == "out":
                self.store.msg_update(m["id"], status="acked")
            return
        if t == "status":
            st = self._settings(rid).get("agent_status") or {}
            st[msg.sender] = {**msg.payload, "at": self.clock(), "task_key": msg.task_key}
            self._settings(rid, agent_status=st)
            if msg.sender == "architecture" and msg.payload.get("session_id"):
                arch = self._settings(rid).get("arch") or {}
                keep = {k: msg.payload[k] for k in ("session_id", "links", "request_id") if msg.payload.get(k)}
                self._settings(rid, arch={**arch, **keep, "status": msg.payload.get("state", "")})
                ui = (msg.payload.get("links") or {}).get("ui")
                if ui:
                    self.alert(rid, f"the Architecture Agent has questions for the developer: {ui}", "the developer")
            if msg.sender == "jira" and msg.payload.get("chat_id"):
                self.on_jira_chat(rid, msg.payload)
            return
        if t == "command":
            raise FlowError("agents do not send commands to POA; send a question instead")
        if t == "error":
            self.monitor.raise_(rid, "AGENT_ERROR", "error", f"{msg.sender}: {msg.payload.get('message') or msg.payload.get('error') or msg.payload}",
                                agent=msg.sender, task_key=msg.task_key, dedupe=f"{rid}:err:{msg.sender}:{msg.task_key}:{msg.payload.get('code', '')}",
                                data={"code": str(msg.payload.get("code", "")), "message_id": msg.message_id})
            return
        if t == "question":
            q = str(msg.payload.get("question") or msg.payload.get("text") or "")
            opts = [{"id": str(i + 1), "label": str(o)} for i, o in enumerate(msg.payload.get("options", []) or [])]
            self.ask(rid, "agent_question", f"{self.agents[msg.sender].name} asks: {q}", opts, "", allow_text=True,
                     blocking=False, meta={"agent": msg.sender, "message_id": msg.message_id, "task_key": msg.task_key})
            return
        if msg.sender == "memory" and t in ("result", "answer"):
            req = self._settings(rid).get("memory_request") or {}
            if msg.stage == "MEMORY_CHECKED" or (req and msg.reply_to == req.get("message_id")) or "features" in msg.payload:
                self.on_memory_result(rid, msg.payload, msg.sender)
                return
        if t in ("handoff", "result") and msg.stage:
            if msg.payload.get("tdrf_id"):
                self._settings(rid, tdrf_id=str(msg.payload["tdrf_id"]))
            self.monitor.stage_event(rid, msg)
            if msg.sender == "architecture" and msg.stage == "ARCH_DRAFTED":
                self.on_arch_drafted(rid, msg.payload)
            elif msg.sender == "architecture" and msg.stage == "ARCH_APPROVED":
                self.forward_architecture(rid)

    def _apply_agent_question(self, rid, a, choices, text, actor) -> None:
        meta = a["meta"]
        chosen = [o["label"] for o in a["options"] if o["id"] in choices]
        self.send(rid, meta["agent"], "answer", "", {"answer": text or ", ".join(chosen), "by": actor},
                  task_key=meta.get("task_key", ""), reply_to=meta.get("message_id", ""), key_parts=("answer", a["id"]))
        self.dispatch(rid)

    # ------------------------------------------------------------------ periodic work
    def tick(self) -> dict:
        """Send what is due, run the monitor, let the resolver act. Idempotent; call it as often as you like."""
        sent = self.dispatch()
        for poll in (self.poll_architecture, self.poll_jira, self.read_jira_statuses):
            try:
                poll()
            except Exception as e:  # noqa: BLE001 - one agent's outage never stops the monitor
                import logging
                logging.getLogger("poa.flow").warning("%s failed: %s", poll.__name__, e)
        self.free_code_waits()
        raised = self.monitor.check_all()
        handled = self.resolver.handle_open()
        if self._broadcast_cancellations():
            sent += self.dispatch()                              # cancellations go out now, not on the next tick
        return {"sent": sent, "raised": raised, "handled": handled}

    def free_code_waits(self) -> int:
        """Requests that were handed off while another request held some of their code: claim the areas that are free
        now (the holder was delivered or cancelled), record it, and tell the TDRF agent which tasks may start."""
        n = 0
        for r in self.store.runs():
            if r["status"] != "HANDED_OFF":
                continue
            s = self.p.settings(r["id"])
            if s.get("flow") != "team" or not s.get("blocked_by"):
                continue
            still = sorted({h for a in s.get("code_areas") or [] if (h := self.store.lock_claim(a, r["id"])) != r["id"]})
            if still == s["blocked_by"]:
                continue
            freed = sorted(set(s["blocked_by"]) - set(still))
            self._settings(r["id"], blocked_by=still)
            self.event(r["id"], f"{', '.join(freed)} no longer holds shared code; "
                                + (f"still waiting on {', '.join(still)}" if still else "all its code areas are now locked for it"))
            if freed:
                self.send(r["id"], "tdrf", "command", "", {"action": "unblocked", "freed_by": freed, "still_blocked_by": still,
                                                          "code_areas": self.store.locks_of(r["id"])},
                          key_parts=("unblocked", *freed))
            n += 1
        return n

    def _broadcast_cancellations(self) -> int:
        """Safety net: settle any cancelled request that was not settled when it was cancelled."""
        return sum(self.settle_cancelled(r["id"], dispatch=False) for r in self.store.runs() if r["status"] == "CANCELLED")

    def settle_cancelled(self, rid: str, dispatch: bool = True) -> int:
        """A cancelled request: messages still queued are withdrawn (never delivered later), agents that already got
        work are told to cancel (once each), its code locks are released and its open incidents closed. Safe to call
        again: anything left over (for example from a request cancelled before this clean-up existed) is tidied up."""
        s = self._settings(rid)
        if self.store.run(rid)["status"] != "CANCELLED" or s.get("flow") != "team":
            return 0
        pending = self.store.msg_list(rid, status="pending", direction="out")
        incidents = self.store.incidents_list(rid, "open")
        locks = self.store.locks_of(rid)
        if s.get("cancel_broadcast") and not (pending or incidents or locks):
            return 0
        for m in pending:
            self.store.msg_update(m["id"], status="cancelled", last_error="the request was cancelled")
        out = self.store.msg_list(rid, direction="out")
        already = {m["receiver"] for m in out if m["type"] == "command" and (m.get("payload") or {}).get("action") == "cancel"}
        told = sorted({m["receiver"] for m in out if m["receiver"] in self.agents and m["status"] == "acked"} - already)
        for a in told:
            self.send(rid, a, "command", "", {"action": "cancel", "reason": "the request was cancelled"}, key_parts=("cancel",))
        self.store.locks_release(rid)
        freed = self.free_code_waits()                           # requests waiting on this one take the code now
        for inc in incidents:
            self.store.incident_update(inc["id"], status="resolved", action="the request was cancelled")
        self._settings(rid, cancel_broadcast=True)
        self.event(rid, f"cancelled: {len(pending)} queued message(s) withdrawn; cancel sent to {', '.join(told) or 'no agent'}; "
                        f"code locks released; {len(incidents)} open problem(s) closed")
        if dispatch and told:
            self.dispatch(rid)
        if dispatch and freed:
            self.dispatch()                                      # the waiting requests' TDRF agent hears it now
        return len(told) + len(pending) + len(incidents)

    # ------------------------------------------------------------------ for people and agents
    def timeline(self, rid: str) -> dict:
        s = self._settings(rid)
        return {"request_id": rid, "flow": s.get("flow", "internal"), "tdrf_id": s.get("tdrf_id", ""), "status": self.store.run(rid)["status"],
                "pipeline_stage": s.get("pipeline_stage"), "scope": s.get("scope"), "project": s.get("project_confirmed"),
                "memory": {"source": s.get("memory_source"), "degraded": bool(s.get("memory_degraded")),
                           "report": self.p._latest_dict(rid, "memory_report")},
                "asks": self.asks(rid), "agent_status": s.get("agent_status") or {},
                "messages": [{k: m[k] for k in ("id", "direction", "sender", "receiver", "type", "stage", "task_key", "seq",
                                                "status", "attempts", "last_error", "created_at")} for m in self.store.msg_list(rid)],
                "incidents": self.store.incidents_list(rid), "locks": self.store.locks_of(rid),
                "blocked_by": s.get("blocked_by") or [],
                "architecture": {k: (s.get("arch") or {}).get(k) for k in ("session_id", "status", "links", "approved", "request_id")},
                "jira": {**{k: (s.get("jira") or {}).get(k) for k in ("chat_id", "title", "tickets", "created", "done")},
                         "status": {k: v for k, v in (s.get("jira_status") or {}).items() if not k.startswith("_")},
                         "status_error": (s.get("jira_status") or {}).get("_error", "")}}


ROUTE = re.compile(r"^(?:(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+)?(/\S*)$", re.I)


def code_area(where: str) -> str:
    """The lockable code area for a finding or file. A route counts as its resource (POST /api/v1/mentors/{id}/request
    and GET /api/mentors/dashboard are both route:mentors), so two requests on the same resource meet; a file or a
    graph node is used as it is."""
    w = re.sub(r":\d+$", "", str(where).strip()).strip("/")
    if not w:
        return ""
    m = ROUTE.match(str(where).strip())
    if m:
        segs = [x for x in m.group(1).split("/") if x and not x.startswith(("{", ":", "<")) and x.lower() != "api"
                and not re.fullmatch(r"v\d+", x, re.I)]
        return f"route:{segs[0].lower()}" if segs else ""
    return w


def parse_choices(text: str, a: dict) -> list[str] | None:
    """Read option choices out of free text: "all", "none", "1, 3", option ids (REQ-2) or option labels."""
    t = text.strip().lower()
    opts = a["options"]
    if not t:
        return None
    first = t.splitlines()[0]
    if re.search(r"\b(all|everything|all of them)\b", first):
        return [o["id"] for o in opts]
    if re.search(r"\b(none|nothing|keep (them|it) as (they are|it is)|no changes?)\b", first) and a["multi"]:
        return []
    found = []
    for o in opts:
        if re.search(rf"(?<![\w-]){re.escape(o['id'].lower())}(?![\w-])", t) or (len(o["label"]) > 3 and o["label"].lower() in t):
            found.append(o["id"])
    for n in re.findall(r"(?<![\w-])(\d{1,2})(?![\w-])", first):
        i = int(n) - 1
        if 0 <= i < len(opts) and opts[i]["id"] not in found:
            found.append(opts[i]["id"])
    if not found:
        return None
    return found if a["multi"] else found[:1]
