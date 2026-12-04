"""The Architecture Agent (Raj Shrivastav) through its own REST API (Architecture-agent-API.md, draft of 4 Dec 2026).

It does not speak poa.msg/v1, so this adapter translates both ways and the rest of POA sees ordinary messages:

  POA -> Architecture Agent
    handoff ARCH_REQUEST   POST /api/tdrf/request: what to build, what exists, the architecture brief. Same request_id
                           again = the same run (safe retries); POA keeps request_id and task_key fixed per request.
    answer ARCH_DECISION   POST /api/session/{id}/approval: the manager's decision, recorded in the agent's gate
    answer ARCH_FEEDBACK   POST /api/session/{id}/message: the requested changes; the agent revises the document in the
                           same session (can take minutes: a timeout is not a failure)
    command status         polls the run now
  Architecture Agent -> POA (GET /api/session/{id}/result every POLL_SECONDS; every WEBHOOK_POLL_SECONDS once the
  agent has notified POA at /api/flow/messages, where a notification only means "poll this run now")
    awaiting_input / in_progress   status (shown on the request, with the developer's UI link)
    failed                         error (the resolver sends the same request again, then escalates)
    completed, artifacts.version n result ARCH_DRAFTED for document version n, after POA has stored document.json;
                                   a higher version is a revision, and the manager approves it again
    gate.state == "approved"       result ARCH_APPROVED (only "approved" counts; see POA-answers.md, 4 Dec 2026)

request_id is POA's run id for the life of the request (a different one would start a second run); the TDRF number
goes into context.

The developer's readback ("Write the architecture doc") is a human decision: POA never answers it.
Authentication: Bearer key from the variable named in token_env (ARCH_AGENT_API_KEY); never logged.
"""
from __future__ import annotations

import httpx

from ..contracts import Plan, RequirementSet
from .envelope import key_for, new_id, now_iso
from .transport import Delivery

PROTOCOL = "architecture-api"
POLL_SECONDS = 45
WEBHOOK_POLL_SECONDS = 600     # a slow safety net once the agent sends notifications (they can be missed)
FEEDBACK_TIMEOUT = 280         # revising takes minutes; a read timeout means "still working", not a failure
FEEDBACK_RESEND_S = 900        # no new document version 15 minutes after the feedback: send it once more
START_TIMEOUT = 280            # the API answers after the agent's first turn: up to a few minutes
MAX_BODY = 4_000_000           # the API refuses bodies over 4.5 MB


class ArchitectureAPI:
    def __init__(self, agent, http: httpx.Client | None = None):
        self.agent = agent
        self.base = agent.url.rstrip("/")
        self.http = http or httpx.Client()

    def _headers(self) -> dict:
        h = {"Content-Type": "application/json", "Accept": "application/json"}
        if self.agent.token:
            h["Authorization"] = f"Bearer {self.agent.token}"
        return h

    def _url(self, path_or_link: str) -> str:
        return path_or_link if path_or_link.startswith("http") else self.base + path_or_link

    def get(self, path_or_link: str, timeout: float = 30) -> httpx.Response:
        return self.http.get(self._url(path_or_link), headers=self._headers(), timeout=timeout)

    def health(self) -> bool:
        try:
            r = self.http.get(self.base + "/api/health", timeout=10)
            return r.status_code == 200 and bool(r.json().get("ok"))
        except Exception:  # noqa: BLE001
            return False

    # ------------------------------------------------------------------ outbound: the engine's transport for this agent
    def send(self, wire: dict) -> Delivery:
        t, rid = wire.get("type"), wire.get("request_id", "")
        if t == "handoff" and wire.get("stage") == "ARCH_REQUEST":
            body = wire["payload"]["request"]
            try:
                r = self.http.post(self.base + "/api/tdrf/request", json=body, headers=self._headers(), timeout=START_TIMEOUT)
            except httpx.HTTPError as e:
                return Delivery(False, error=f"{type(e).__name__}: {e}"[:300], temporary=True)
            if r.status_code >= 400:
                detail = _detail(r)
                return Delivery(False, error=f"HTTP {r.status_code}: {detail}", status=r.status_code,
                                temporary=r.status_code in (408, 429, 500, 502, 503, 504))
            data = r.json()
            return Delivery(True, [_msg(rid, "status", "", key_for("arch-start", data.get("session_id"), body["request_id"]),
                                        {"state": data.get("status", ""), "session_id": data.get("session_id", ""),
                                         "links": data.get("links") or {}, "existing": bool(data.get("existing")),
                                         "waiting_for": data.get("waiting_for", ""), "request_id": body["request_id"],
                                         "message": _state_text(data.get("status", ""), data.get("waiting_for", ""))},
                                        reply_to=wire.get("message_id", ""))], status=r.status_code)
        p = wire.get("payload") or {}
        if t == "answer" and wire.get("stage") == "ARCH_DECISION" and p.get("session_id"):
            body = {"decision": p["decision"], "approver": p.get("approver", ""), "role": p.get("role", "manager")}
            if p.get("comment"):
                body["comment"] = p["comment"]
            return self._post(f"/api/session/{p['session_id']}/approval", body, 30, retry_on_timeout=True)
        if t == "answer" and wire.get("stage") == "ARCH_FEEDBACK" and p.get("session_id"):
            return self._post(f"/api/session/{p['session_id']}/message", {"text": p["text"]}, FEEDBACK_TIMEOUT,
                              retry_on_timeout=False)
        return Delivery(True)                   # commands ("status" is the next poll), acks: nothing to send

    def _post(self, path: str, body: dict, timeout: float, retry_on_timeout: bool) -> Delivery:
        try:
            r = self.http.post(self.base + path, json=body, headers=self._headers(), timeout=timeout)
        except httpx.ReadTimeout:
            if retry_on_timeout:
                return Delivery(False, error="timed out", temporary=True)
            return Delivery(True, status=0)     # the agent is revising; the poll sees the new version
        except httpx.HTTPError as e:            # not sent at all: safe to send again
            return Delivery(False, error=f"{type(e).__name__}: {e}"[:300], temporary=True)
        if r.status_code >= 400:
            return Delivery(False, error=f"HTTP {r.status_code}: {_detail(r)}", status=r.status_code,
                            temporary=r.status_code in (429, 500, 502, 503, 504) and retry_on_timeout)
        return Delivery(True, status=r.status_code)

    # ------------------------------------------------------------------ inbound: one poll of a run
    def poll(self, rid: str, arch: dict, engine) -> list[dict]:
        links = arch.get("links") or {}
        try:
            r = self.get(links.get("result") or f"/api/session/{arch['session_id']}/result")
        except httpx.HTTPError as e:
            return [_msg(rid, "status", "", key_for("arch-unreachable", arch["session_id"], int(engine.clock() // 600)),
                         {"state": "unreachable", "message": f"could not reach the Architecture Agent: {type(e).__name__}"})]
        if r.status_code == 404:
            return [_msg(rid, "error", "", key_for("arch-404", arch["session_id"]),
                         {"code": "unknown_session", "message": f"the Architecture Agent does not know session {arch['session_id']}"})]
        if r.status_code >= 400:
            return []                                                       # temporary: next poll
        res = r.json()
        st, sid = res.get("status", ""), arch["session_id"]
        if st == "failed":
            return [_msg(rid, "error", "", key_for("arch-failed", sid, res.get("status_detail", "")),
                         {"code": "run_failed", "message": res.get("status_detail") or "the architecture run failed"})]
        if st != "completed":
            return [_msg(rid, "status", "", key_for("arch-state", sid, st),
                         {"state": st, "message": _state_text(st, ""), "ui": links.get("ui", ""), "waiting_on": "developer" if st == "awaiting_input" else ""})]
        out = []
        version = int((res.get("artifacts") or {}).get("version") or 1)
        have = arch.get("doc_version") or (1 if arch.get("document_stored") else 0)
        if version > have:
            d = self.get(links.get("document_json") or f"/api/session/{sid}/document.json")
            if d.status_code >= 400:
                return []
            engine.store.put(rid, "architecture_doc", {"session_id": sid, "version": version, "document": d.json(),
                                                       "fetched_at": now_iso()})
        comp = res.get("standards_compliance") or {}
        gate_d = res.get("gate") or {}
        out.append(_msg(rid, "result", "ARCH_DRAFTED", key_for("arch-drafted", sid, version), {"version": version,
            "session_id": sid, "key_decisions": res.get("key_decisions", []), "open_questions": res.get("open_questions", []),
            "decision_log_entries": len(res.get("decision_log", []) or []), "gate": res.get("gate") or {},
            "standards": {k: comp.get(k) for k in ("total", "met", "exception")}, "cost": res.get("cost"),
            "document": links.get("document", ""), "document_json": links.get("document_json", ""), "ui": links.get("ui", "")}))
        if gate_d.get("state") == "approved":                            # only "approved" is approved
            out.append(_msg(rid, "result", "ARCH_APPROVED", key_for("arch-approved", sid, version),
                            {"session_id": sid, "version": version, "gate": "approved",
                             "approved_by": gate_d.get("decided_by") or "the architecture gate"}))
        return out


def _detail(r: httpx.Response) -> str:
    try:
        body = r.json()
        d = body.get("detail", body)
        if isinstance(d, dict) and d.get("problems"):
            return "; ".join(map(str, d["problems"]))[:400]
        return str(d)[:400]
    except ValueError:
        return r.text[:300]


def _state_text(status: str, waiting_for: str) -> str:
    return {"awaiting_input": "waiting for the developer's answers in the Architecture Agent",
            "in_progress": "the Architecture Agent is working", "completed": "the architecture document is ready",
            "failed": "the run failed"}.get(status, status or "started")


def _msg(rid: str, type_: str, stage: str, key: str, payload: dict, reply_to: str = "") -> dict:
    return {"schema": "poa.msg/v1", "message_id": new_id(), "request_id": rid, "from": "architecture", "to": "poa",
            "type": type_, "stage": stage, "seq": 0, "idempotency_key": key, "reply_to": reply_to, "sent_at": now_iso(),
            "payload": payload}


def build_request(engine, rid: str) -> dict:
    """What POA sends: the request in the Architecture Agent's format (see the API's field table)."""
    p, s = engine.p, engine.p.settings(rid)
    run = engine.store.run(rid)
    reqs = engine.store.get(rid, "requirements", RequirementSet)
    plan = engine.store.get(rid, "plan", Plan)
    gap = p._latest_dict(rid, "gap") or {}
    an = reqs.analysis
    arch = s.get("arch") or {}
    request_id = arch.get("request_id") or rid             # fixed for the life of the request
    lines = [run["title"], "", an.document_summary or "", ""]
    for r in an.requirements:
        lines.append(f"{r.key} {r.title} ({r.priority.value}): {r.description}")
        lines += [f"  - acceptance: {c.statement}" for c in r.acceptance_criteria]
        if r.business_rules:
            lines += [f"  - rule: {b}" for b in r.business_rules]
    if plan:
        lines += ["", "Planned work:", plan.draft.solution.summary]
        lines += [f"- {t.key} {t.title}: {t.description}" for t in plan.draft.tasks]
    proj = s.get("project_confirmed") or {}
    profile = gap.get("profile") or {}
    tech = [t.get("name") for t in profile.get("tech_stack", []) if t.get("name")][:15]
    findings = (gap.get("analysis") or {}).get("findings", [])
    changes = any(f.get("classification") in ("EXTEND", "EXISTING", "MODIFY") for f in findings)
    mem = engine.p._latest_dict(rid, "memory_report") or {}
    where = sorted({str(w) for f in mem.get("features", []) for w in f.get("where", [])})[:30]
    existing = []
    if not s.get("project_new"):
        repos = proj.get("repos") or ([run["project_id"]] if profile.get("mode") == "existing" else [])
        for repo in repos:
            existing.append({"name": repo, "type": "backend", "relation": "extend" if (changes or where) else "reuse",
                             "description": f"Existing repository of the {proj.get('project') or run['project_id']} project",
                             **({"tech": tech} if tech else {}), **({"notes": "Code the change touches: " + ", ".join(where)} if where else {})})
    from ..skills.handoffs import architecture_brief
    context = [{"name": "poa-architecture-brief.md", "text": architecture_brief(p, rid)[:1_500_000]}]
    if s.get("tdrf_id"):
        context.append({"name": "tdrf.md", "text": f"TDRF record: {s['tdrf_id']}"})
    if mem:
        context.append({"name": "memory-agent-findings.md", "text": engine.memory_context(rid)[:500_000]})
    body = {"request_id": request_id, "task_key": rid,
            "project": {"name": proj.get("project") or run["project_id"], "summary": (an.document_summary or run["title"])[:500]},
            "build": "\n".join(lines)[:1_000_000],
            **({"existing": existing} if existing else {}),
            "constraints": sorted({c for r in an.requirements for c in r.constraints})[:40],
            "assumptions": [a.statement for a in an.assumptions][:40],
            "open_questions": [*(plan.draft.open_questions if plan else [])][:30],
            "context": context}
    import json
    while len(json.dumps(body)) > MAX_BODY and body["context"]:
        body["context"].pop()
    return body
