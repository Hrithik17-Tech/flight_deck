"""HTTP surface of the sub-agent hub and of e-mail intake (registered from server.create_app).

Hub (shared by every agent):
  GET  /api/hub                      sub-agents, schemas, live load (running / waiting / calls / latency / callers)
  POST /api/hub/{id}                 {"input": {...}, "priority": 0-100, "idempotency_key": "..."} -> result
  POST /mcp                          MCP over Streamable HTTP (JSON): initialize, tools/list, tools/call
  Auth: dashboard login, or an agent token with scope `hub` (poa.integrations.agent_auth). A named token identifies
  the caller; with the legacy shared token agents name themselves with the `X-POA-Agent` header.

E-mail:
  POST /api/inbound/email            inbound-mail webhook (raw MIME, SendGrid, Mailgun, Postmark); token
                                     POA_INBOUND_EMAIL_TOKEN as Bearer or ?token= (closed when unset)
  POST /api/inbound/email/poll       fetch the IMAP mailbox now (Vercel Cron: Bearer $CRON_SECRET, or a logged-in user)
  GET  /api/mail                     what arrived and what POA did with it
  POST /api/mail/release             {"message_id"}: start a run from an e-mail the triage held for review
"""
from __future__ import annotations

import hmac
import os

from fastapi import Body, FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse

from .hub import HubError


def agent_token_ok(request: Request) -> bool:
    """True when the request carries a valid agent token (set by the server middleware, poa.integrations.agent_auth)."""
    return getattr(request.state, "agent", None) is not None


def register(app: FastAPI, p, worker, session_user, users: dict, serverless: bool, start_poller: bool = False) -> None:
    def caller_of(request: Request) -> str:
        agent = (request.headers.get("x-poa-agent") or "").strip()[:60]
        principal = getattr(request.state, "agent", None)
        if principal is not None:                   # named token: the token decides who called, not the header
            return principal.caller if principal.source != "legacy" else f"agent:{agent or 'remote'}"
        user = session_user(request) if users else None
        return f"user:{user}" if user else f"agent:{agent or 'local'}"

    def locked(rid: str, fn):
        lock = worker.lock_for(rid)
        if not lock.acquire(timeout=30):
            raise RuntimeError(f"{rid} is busy; the e-mail will be retried")
        try:
            return fn()
        finally:
            lock.release()

    def kick(rid: str):
        if rid and not serverless:
            worker.submit(rid)

    if start_poller and not serverless:              # long-running server: poll the mailbox in the background
        from .mail import MailPoller
        app.state.mail_poller = MailPoller(p, locked)
        app.add_event_handler("startup", app.state.mail_poller.start)
        app.add_event_handler("shutdown", app.state.mail_poller.stop)

    # ------------------------------------------------------------------ hub
    @app.get("/api/hub")
    def hub_list():
        return p.hub.describe()

    @app.post("/api/hub/{sid}")
    def hub_invoke(sid: str, request: Request, body: dict = Body(default={})):
        try:
            return p.hub.invoke(sid, body.get("input", {}), caller=caller_of(request),
                                priority=float(body.get("priority", 50)), idempotency_key=body.get("idempotency_key"),
                                wait_timeout=min(float(body.get("wait_timeout", 30)), 120))
        except HubError as e:
            raise HTTPException(e.status, str(e))

    @app.post("/mcp")
    async def mcp(request: Request):
        open_local = not users and not serverless and not p.agent_auth.configured()
        if not (open_local or agent_token_ok(request) or (users and session_user(request))):
            return JSONResponse({"jsonrpc": "2.0", "id": None, "error": {"code": -32001, "message": "unauthorized"}},
                                status_code=401)
        try:
            msg = await request.json()
        except ValueError:
            return JSONResponse({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "parse error"}},
                                status_code=400)
        caller = caller_of(request)
        from starlette.concurrency import run_in_threadpool
        if isinstance(msg, list):
            out = [r for r in [await run_in_threadpool(p.hub.mcp, m, caller) for m in msg] if r is not None]
            return JSONResponse(out) if out else JSONResponse(None, status_code=202)
        res = await run_in_threadpool(p.hub.mcp, msg, caller)
        return JSONResponse(res) if res is not None else JSONResponse(None, status_code=202)

    @app.get("/mcp")
    def mcp_get():
        raise HTTPException(405, "this MCP server answers POST requests with JSON (no SSE stream)")

    # ------------------------------------------------------------------ handoffs to the other pipeline agents
    from fastapi.responses import PlainTextResponse

    def handoff(sid: str, payload: dict, request: Request):
        try:
            return p.hub.invoke(sid, payload, caller=caller_of(request), priority=60)
        except HubError as e:
            raise HTTPException(409 if e.status == 400 else e.status, str(e))

    @app.get("/api/runs/{rid}/handoff")
    def handoff_envelope(rid: str, request: Request):
        """Flight Control envelope: stage, gates, prioritised tasks, DPDP profile, links to every artifact."""
        return handoff("handoff-packager", {"run_id": rid}, request)

    @app.get("/api/runs/{rid}/handoff/architecture.md", response_class=PlainTextResponse)
    def handoff_architecture(rid: str, request: Request):
        return PlainTextResponse(handoff("architecture-brief", {"run_id": rid}, request)["markdown"],
                                 media_type="text/markdown; charset=utf-8")

    @app.get("/api/runs/{rid}/handoff/readback.md", response_class=PlainTextResponse)
    def handoff_readback(rid: str, request: Request):
        return PlainTextResponse(handoff("readback-writer", {"run_id": rid}, request)["markdown"],
                                 media_type="text/markdown; charset=utf-8")

    @app.get("/api/runs/{rid}/handoff/jira.json")
    def handoff_jira(rid: str, request: Request, project_key: str = "", base_branch: str = ""):
        return handoff("jira-ticket-writer", {"run_id": rid, "project_key": project_key, "base_branch": base_branch},
                       request)["tickets"]

    @app.get("/api/runs/{rid}/handoff/context/{key}.md", response_class=PlainTextResponse)
    def handoff_context(rid: str, key: str, request: Request):
        return PlainTextResponse(handoff("context-pack-builder", {"run_id": rid, "task_key": key}, request)["markdown"],
                                 media_type="text/markdown; charset=utf-8")

    # ------------------------------------------------------------------ e-mail
    @app.post("/api/inbound/email")
    async def inbound_email(request: Request, token: str = "", authorization: str | None = Header(None)):
        from .mail import process_raw, raw_from_webhook
        secret = os.environ.get("POA_INBOUND_EMAIL_TOKEN", "")
        if not secret:
            raise HTTPException(503, "inbound e-mail is not configured (set POA_INBOUND_EMAIL_TOKEN)")
        given = (authorization or "").removeprefix("Bearer ").strip() or token
        if not hmac.compare_digest(given, secret):
            raise HTTPException(401, "invalid token")
        ctype = request.headers.get("content-type", "")
        form = None
        if ctype.startswith(("multipart/form-data", "application/x-www-form-urlencoded")):
            f = await request.form()
            form = {k: (await v.read() if hasattr(v, "read") else v) for k, v in f.items()}
            body = b""
        else:
            body = await request.body()
        if len(body) > 25_000_000:
            raise HTTPException(413, "e-mail larger than 25 MB")
        try:
            raw = raw_from_webhook(ctype, body, form)
        except (ValueError, KeyError) as e:
            raise HTTPException(422, f"could not read the e-mail payload: {e}")
        from starlette.concurrency import run_in_threadpool
        rec = await run_in_threadpool(process_raw, p, raw, "webhook", locked)
        kick(rec.get("run_id", ""))
        return {k: rec.get(k) for k in ("message_id", "status", "kind", "run_id", "detail", "duplicate")}

    @app.api_route("/api/inbound/email/poll", methods=["GET", "POST"])
    def poll_email(request: Request, authorization: str | None = Header(None)):
        from .mail import poll_imap
        cron = os.environ.get("CRON_SECRET", "")
        allowed = (cron and hmac.compare_digest(authorization or "", f"Bearer {cron}")) or \
            (users and session_user(request)) or (not users and not serverless)
        if not allowed:
            raise HTTPException(401, "login or CRON_SECRET required")
        out = poll_imap(p, locked)
        for r in out.get("processed", []):
            kick(r.get("run_id") or "")
        return out

    @app.get("/api/mail")
    def mail_list():
        from .mail import imap_configured
        return {"imap": imap_configured(), "webhook": bool(os.environ.get("POA_INBOUND_EMAIL_TOKEN")),
                "smtp_replies": bool(os.environ.get("POA_SMTP_HOST")),
                "allowed_senders": os.environ.get("POA_EMAIL_ALLOWED_SENDERS", ""),
                "messages": p.store.mail_list()}

    @app.post("/api/mail/release")
    def mail_release(body: dict = Body(...)):
        from .mail import release
        try:
            rec = release(p, str(body.get("message_id", "")), locked)
        except ValueError as e:
            raise HTTPException(409, str(e))
        kick(rec.get("run_id", ""))
        return rec
