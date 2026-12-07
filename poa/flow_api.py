"""HTTP surface of the team pipeline (registered from server.create_app).

Agents (token scope `flow`, or the legacy shared token):
  POST /api/flow/messages                     a poa.msg/v1 message (a copy of each hand-off, results, questions,
                                              status, errors, acknowledgements). A token named after an agent may
                                              only send as that agent.
People (dashboard login) and agents:
  GET  /api/flow/agents                       the team agents and whether each is connected
  GET  /api/runs/{id}/flow                    timeline: stage, scope, project, memory answer, questions, every
                                              message, incidents, code locks
  GET  /api/runs/{id}/flow/status             "where is my request?" in one sentence (resolver)
  GET  /api/runs/{id}/asks                    questions to the requester
  POST /api/runs/{id}/asks/{ask}/answer       {"choices": [...], "text": "..."}
  POST /api/runs/{id}/flow/command            {"to": "git", "action": "pause|resume|retry|cancel|status|change", ...}
  GET  /api/flow/incidents?status=open        what the monitor raised and what the resolver did
  POST /api/flow/incidents/{id}/resolve       {"note": "..."}: a person closes it (a paused task resumes)
  POST /api/inbound/flow/tick                 send due messages, run the monitor (cron on serverless hosts)
"""
from __future__ import annotations

import hmac
import os

from fastapi import Body, FastAPI, Header, HTTPException, Request

from .flow.engine import FlowError


def register(app: FastAPI, p, actor, guard, kick, users: dict, serverless: bool, session_user) -> None:
    def who(request: Request) -> str:
        a = getattr(request.state, "agent", None)
        if a is not None:
            return a.caller
        return actor(request.headers.get("x-poa-actor"))

    def maybe_tick() -> None:
        """Serverless hosts have no background worker, and a free Vercel plan runs cron only daily. So any busy request
        (the dashboard's 15-second badge poll, an agent's message) also runs the monitor, at most once a minute across
        every instance (a database lease decides who)."""
        if not serverless:
            return
        import uuid
        owner = uuid.uuid4().hex
        if p.store.try_lease("FLOW-TICK", owner, 60):
            try:
                p.flow.tick()
            except Exception:  # noqa: BLE001 - monitoring must never break the request that carried it
                pass
            # keep the lease until it expires, so the next minute's request runs it again

    def wrap(fn):
        try:
            return fn()
        except FlowError as e:
            raise HTTPException(409, str(e))

    @app.post("/api/flow/messages")
    def flow_message(request: Request, body: dict = Body(...)):
        a = getattr(request.state, "agent", None)
        if a is None and not getattr(request.state, "user", None) and (serverless or p.agent_auth.configured()):
            raise HTTPException(401, "an agent token with scope flow is required")
        via = a.name if a is not None and a.source != "legacy" and a.name in p.flow.agents else None
        if body.get("source") == "architecture-agent" or str(body.get("type", "")).startswith("architecture."):
            # the Architecture Agent's own notification format: only a wake-up, POA re-reads the run's result itself
            if a is not None and via != "architecture":
                raise HTTPException(403, "architecture notifications need the architecture agent's own token")
            try:
                out = p.flow.on_arch_notification(body)
            except FlowError as e:
                raise HTTPException(404, str(e))
            maybe_tick()
            return out
        if (body.get("source") == "project-memory" or body.get("type") == "memory.reindexed"
                or (via == "memory" and "commit" in body and "schema" not in body)):
            # the memory agent's re-index notice (its own format)
            if a is not None and via != "memory":
                raise HTTPException(403, "re-index notices need the memory agent's own token")
            try:
                return p.flow.on_memory_reindexed(body)
            except FlowError as e:
                raise HTTPException(422, str(e))
        if "jira_session" in body and "schema" not in body:
            # the Jira agent's push after a turn (its own format): only a wake-up, POA re-reads the chat itself
            if a is not None and via != "jira":
                raise HTTPException(403, "Jira pushes need the Jira agent's own token")
            try:
                out = p.flow.on_jira_notification(body)
            except FlowError as e:
                raise HTTPException(404, str(e))
            maybe_tick()
            return out
        missing = [k for k in ("request_id", "from", "to", "type") if not body.get(k)]
        if missing:
            raise HTTPException(422, f"not a poa.msg/v1 message: missing {', '.join(missing)}")
        rid = str(body.get("request_id", ""))
        try:
            p.store.run(rid)
        except Exception:
            raise HTTPException(404, f"unknown request {rid}")
        out = wrap(lambda: guard(lambda r: p.flow.receive(body, via=via), rid))
        kick(rid)
        if serverless:
            p.flow.dispatch(rid)              # replies and commands go out now, not on the next tick
        maybe_tick()
        return out

    def team_runs():
        for r in p.store.runs():
            s = p.settings(r["id"])
            if s.get("flow") == "team":
                yield r, s

    @app.get("/api/flow/asks")
    def all_asks(status: str = "open"):
        """Questions waiting for requesters, across every request (newest first)."""
        out = []
        for r, s in team_runs():
            for a in p.flow.asks(r["id"]):
                if status == "open" and a.get("answered") is not None:
                    continue
                out.append({**a, "run_id": r["id"], "title": r["title"], "requester": s.get("requester", ""),
                            "channel": s.get("channel", ""), "project": r["project_id"], "run_status": r["status"]})
        return sorted(out, key=lambda a: -a["created_at"])

    @app.get("/api/flow/summary")
    def summary():
        maybe_tick()
        counts: dict[str, int] = {}
        stages: dict[str, int] = {}
        for r, s in team_runs():
            counts[r["status"]] = counts.get(r["status"], 0) + 1
            if r["status"] == "HANDED_OFF":
                stages[s.get("pipeline_stage") or "PLANNED"] = stages.get(s.get("pipeline_stage") or "PLANNED", 0) + 1
        open_inc = p.store.incidents_list(status="open")
        return {"team_runs": sum(counts.values()), "by_status": counts, "with_agents_by_stage": stages,
                "open_questions": sum(1 for r, _ in team_runs() for a in p.flow.asks(r["id"]) if a.get("answered") is None),
                "open_incidents": len(open_inc), "incidents_needing_a_person": sum(1 for i in open_inc if i["severity"] == "error"),
                "agents": [{"id": a.id, "name": a.name, "owner": a.owner, "connected": a.connected} for a in p.flow.agents.values()],
                "default_flow": os.environ.get("POA_FLOW", "internal"),
                "runs": [{"id": r["id"], "title": r["title"], "status": r["status"], "project": r["project_id"],
                          "stage": s.get("pipeline_stage"), "tdrf_id": s.get("tdrf_id", ""), "requester": s.get("requester", ""),
                          "updated_at": r["updated_at"]} for r, s in team_runs()][:200]}

    @app.get("/api/flow/agents")
    def flow_agents():
        return [{"id": a.id, "name": a.name, "owner": a.owner, "connected": a.connected, "stage_minutes": a.stage_minutes}
                for a in p.flow.agents.values()]

    @app.get("/api/runs/{rid}/flow")
    def flow_timeline(rid: str):
        p.store.run(rid)
        return p.flow.timeline(rid)

    @app.get("/api/runs/{rid}/flow/status")
    def flow_status(rid: str):
        p.store.run(rid)
        return p.flow.resolver.status_answer(rid)

    @app.get("/api/runs/{rid}/asks")
    def asks(rid: str):
        p.store.run(rid)
        return p.flow.asks(rid)

    @app.post("/api/runs/{rid}/asks/{ask_id}/answer")
    def answer(rid: str, ask_id: str, request: Request, body: dict = Body(default={})):
        choices = body.get("choices") or []
        if not isinstance(choices, list):
            raise HTTPException(422, "choices must be a list of option ids")
        out = wrap(lambda: guard(lambda r: p.flow.answer(r, ask_id, [str(c) for c in choices], str(body.get("text", "")), who(request)), rid))
        kick(rid)
        return {"ok": True, "status": p.store.run(rid)["status"], "ask": out["id"]}

    @app.post("/api/runs/{rid}/flow/command")
    def command(rid: str, request: Request, body: dict = Body(...)):
        p.store.run(rid)
        mid = wrap(lambda: p.flow.command(rid, str(body.get("to", "")), str(body.get("action", "")), str(body.get("task_key", "")),
                                          str(body.get("reason", "")), who(request)))
        return {"ok": True, "message_id": mid}

    @app.get("/api/flow/incidents")
    def incidents(status: str = "", run_id: str = ""):
        return p.store.incidents_list(run_id or None, status or None)

    @app.post("/api/flow/incidents/{iid}/resolve")
    def resolve(iid: str, request: Request, body: dict = Body(default={})):
        try:
            return p.flow.resolver.resolve(iid, who(request), str(body.get("note", "")))
        except LookupError as e:
            raise HTTPException(404, str(e))

    @app.api_route("/api/inbound/flow/tick", methods=["GET", "POST"])
    def tick(request: Request, authorization: str | None = Header(None)):
        cron = os.environ.get("CRON_SECRET", "")
        ok = (cron and hmac.compare_digest(authorization or "", f"Bearer {cron}")) or (users and session_user(request)) \
            or (not users and not serverless)
        if not ok:
            raise HTTPException(401, "login or CRON_SECRET required")
        return p.flow.tick()
