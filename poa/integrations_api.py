"""HTTP surface of POA's integrations with the other pipeline agents (registered from server.create_app).

  GET    /api/integrations                         what is connected (Jira, Flight Control, CodeCommit region)
  POST   /api/runs/{id}/integrations/sync          run Jira / Flight Control sync now (?pull=1 also reads Jira)
  GET    /api/runs/{id}/integrations               Jira issue per task, pull request + CI per task, gate deliveries
  POST   /api/integrations/scm/events              pull-request / review / CI events (scope scm:events)
  POST   /api/integrations/jira/webhook            Jira issue_updated webhook (scope jira:events)
  POST   /api/integrations/flight-control/gates    C7 gate events from Flight Control (scope gates)
  GET    /api/agent-tokens                         scoped agent tokens (logged-in users only)
  POST   /api/agent-tokens                         {"name", "scopes": [...], "note"} -> the token, shown once
  DELETE /api/agent-tokens/{name}                  revoke
"""
from __future__ import annotations

from fastapi import Body, FastAPI, HTTPException, Request

from .integrations.flight_control import GateError


def register(app: FastAPI, p, actor, guard, kick, serverless: bool) -> None:
    def who(request: Request) -> str:
        a = getattr(request.state, "agent", None)
        return a.caller if a else "user"

    def caller_required(request: Request) -> None:
        """Agent endpoints: a token with the right scope (checked by the middleware) or a logged-in user. Open only on
        a local POA that has no agent tokens at all."""
        no_caller = getattr(request.state, "agent", None) is None and not getattr(request.state, "user", None)
        if no_caller and (serverless or p.agent_auth.configured()):
            raise HTTPException(401, "an agent token with the right scope is required")

    def human_only(request: Request) -> None:
        if getattr(request.state, "agent", None) is not None:
            raise HTTPException(403, "agent tokens cannot manage agent tokens")

    @app.get("/api/integrations")
    def integrations():
        from .integrations.agent_auth import SCOPES
        return {**p.integrations.configured(), "agent_auth": bool(p.agent_auth.configured()), "scopes": SCOPES}

    @app.post("/api/runs/{rid}/integrations/sync")
    def sync_now(rid: str, pull: int = 0):
        p.store.run(rid)
        return p.integrations.sync(rid, force=True, pull=bool(pull))

    @app.get("/api/runs/{rid}/integrations")
    def run_integrations(rid: str):
        p.store.run(rid)
        tasks = {}
        for t in p.store.tasks(rid):
            jira = p._latest_dict(rid, f"jira:{t['key']}") or {}
            pr = p._latest_dict(rid, f"pr:{t['key']}") or {}
            if jira or pr:
                tasks[t["key"]] = {"state": t["state"], "jira": jira or None,
                                   "pull_request": pr.get("pr"), "checks": list((pr.get("checks") or {}).values()),
                                   "result_sent": pr.get("result_sent", "")}
        led = p.integrations.flight_control.ledger(rid)
        return {"tasks": tasks, "gates": {"sent": led["sent"], "waiting_tokens": sorted(led["tokens"]),
                                          "returned": sorted(led["returned"])}}

    # ------------------------------------------------------------------ pull requests and CI
    @app.post("/api/integrations/scm/events")
    async def scm_events(request: Request):
        from starlette.concurrency import run_in_threadpool
        caller_required(request)
        from .integrations.scm import parse
        try:
            body = await request.json()
        except ValueError:
            raise HTTPException(400, "send JSON")
        if request.headers.get("x-github-event") == "ping":
            return {"ok": True, "pong": True}
        try:
            events = parse(body, request.headers)
        except ValueError as e:
            raise HTTPException(422, str(e))
        out = []
        for ev in events:
            target = ev.target()
            if target:
                res = await run_in_threadpool(guard, lambda rid, e=ev: p.integrations.bridge.handle(e), target[0])
                kick(target[0])
            else:
                res = p.integrations.bridge.handle(ev)
            out.append(res)
        return {"events": len(events), "results": out}

    # ------------------------------------------------------------------ Jira -> POA
    @app.post("/api/integrations/jira/webhook")
    def jira_webhook(request: Request, body: dict = Body(...)):
        from .integrations.jira import parse_webhook
        caller_required(request)
        j = p.integrations.jira
        ev = parse_webhook(body)
        if ev is None:
            return {"applied": False, "detail": "not a status change of a POA issue"}
        if j is None:
            raise HTTPException(503, "Jira is not configured (POA_JIRA_URL or POA_JIRA_AGENT_URL)")
        try:
            p.store.run(ev["run_id"])
        except Exception:
            return {"applied": False, "detail": f"unknown run {ev['run_id']}"}
        done = guard(lambda rid: j.on_issue_status(rid, ev["task_key"], ev["issue_key"], ev["status"], ev["actor"]),
                     ev["run_id"])
        kick(ev["run_id"])
        return {"applied": True, "detail": done}

    # ------------------------------------------------------------------ Flight Control (C7)
    @app.post("/api/integrations/flight-control/gates")
    def gate_event(request: Request, body: dict = Body(...)):
        caller_required(request)
        rid = str(body.get("request_id", "")).upper()
        if not rid.startswith("RUN-"):
            raise HTTPException(422, "request_id (RUN-xxxxxx) is required")
        try:
            p.store.run(rid)
        except Exception:
            raise HTTPException(404, f"unknown request {rid}")
        try:
            res = guard(lambda r: p.integrations.flight_control.receive(body, who(request)), rid)
        except GateError as e:
            raise HTTPException(409, str(e))
        kick(rid)
        try:
            p.integrations.sync(rid, force=True)
        except Exception:
            pass
        return res

    # ------------------------------------------------------------------ agent tokens
    @app.get("/api/agent-tokens")
    def tokens(request: Request):
        human_only(request)
        return p.agent_auth.describe()

    @app.post("/api/agent-tokens")
    def issue_token(request: Request, body: dict = Body(...)):
        human_only(request)
        try:
            token = p.agent_auth.issue(str(body.get("name", "")), list(body.get("scopes") or []),
                                       str(body.get("note", "")), actor(None))
        except ValueError as e:
            raise HTTPException(422, str(e))
        return {"name": str(body.get("name", "")).strip().lower(), "token": token,
                "note": "shown once: store it in the agent's secret store"}

    @app.delete("/api/agent-tokens/{name}")
    def revoke_token(name: str, request: Request):
        human_only(request)
        if not p.agent_auth.revoke(name):
            raise HTTPException(404, f"no live token named {name}")
        return {"ok": True}
