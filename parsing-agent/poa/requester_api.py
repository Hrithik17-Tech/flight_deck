"""Requester API v1: how other teams' users, apps and agents submit requirements to POA, choose the outputs they want,
answer POA's questions and receive structured results (including UI design previews and images).

Security: fails closed (no POA_API_CLIENTS -> 503), Bearer client tokens compared in constant time, every request is
scoped to the client that created it (another client gets 404), callback URLs are SSRF-checked, answers enter the
pipeline through the same guarded actions as the dashboard (run lock, actor = api:<client>), and clarification text
becomes a CLARIFICATION source (injection guard + quote validation). Requests stay bounded on serverless hosts: the
pipeline itself advances in /step (or the worker), never inside these calls; only an ambiguous free-text answer costs
one short model call."""
from __future__ import annotations

import base64
import json
import os
import uuid
from pathlib import Path

from fastapi import Body, FastAPI, Header, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response

from .contracts import SourceKind
from .contracts.requester import (DELIVERABLE_HELP, AnswerRequest, Deliverable, QuestionKind, SubmitRequest)
from .requesters import REQUESTER_SUBAGENTS
from .requesters import clients as cl
from .requesters import interpreter, liaison, packager
from .requesters.composer import settings_of

TAG = ["Requester API v1"]
MAX_UPLOAD = 4_000_000 if os.environ.get("POA_SERVERLESS") == "1" else 25_000_000


def register(app: FastAPI, p, guard, kick) -> None:
    previous = p.store.on_status                         # keep the existing notifier; questions follow status changes

    def on_status(rid, old, new, reason):
        if previous:
            try:
                previous(rid, old, new, reason)
            except Exception:  # a notifier problem must never block the pipeline
                pass
        try:
            liaison.sync(p, rid)
        except Exception as e:  # webhook/log problems are recorded, never raised into the pipeline
            p.store.log_event(rid, "requester", "liaison", f"sync failed: {type(e).__name__}: {str(e)[:300]}")
    p.store.on_status = on_status

    def client_of(authorization: str | None) -> str:
        if not cl.clients():
            raise HTTPException(503, "the requester API is not configured on this server (POA_API_CLIENTS)")
        c = cl.authenticate(authorization)
        if not c:
            raise HTTPException(401, "missing or invalid client token (Authorization: Bearer <token>)")
        return c

    def own(rid: str, client: str) -> dict:
        try:
            p.store.run(rid)
        except Exception:
            raise HTTPException(404, "request not found")
        rq = settings_of(p, rid)
        if rq.get("client") != client:                  # never reveal that another client's request exists
            raise HTTPException(404, "request not found")
        return rq

    def base(request: Request) -> str:
        return os.environ.get("POA_PUBLIC_URL", "").rstrip("/") or str(request.base_url).rstrip("/")

    def view(rid: str, b: str) -> dict:
        run = p.store.run(rid)
        rq = settings_of(p, rid)
        qs = liaison.question_view(p, rid, b)
        return {"request_id": rid, "external_ref": rq.get("external_ref"), "title": run["title"], "status": run["status"],
                "created_at": run["created_at"], "updated_at": run["updated_at"], "deliverables": rq.get("deliverables"),
                "needs_you": any(q.status == "open" for q in qs),
                "error": liaison.run_error(p, rid),             # what stops the run right now, with an actionable hint
                "open_questions": [q.model_dump(mode="json") for q in qs if q.status == "open"],
                "links": {"self": f"{b}/v1/requests/{rid}", "outputs": f"{b}/v1/requests/{rid}/outputs",
                          "questions": f"{b}/v1/requests/{rid}/questions", "answers": f"{b}/v1/requests/{rid}/answers",
                          "messages": f"{b}/v1/requests/{rid}/messages"}}

    # ------------------------------------------------------------------ discovery
    @app.get("/v1/meta", tags=TAG)
    def meta(authorization: str | None = Header(None)):
        """What this API offers: deliverables, question kinds, webhook events and how they are signed."""
        client_of(authorization)
        return {"api": "poa-requester", "version": "1",
                "deliverables": {d.value: DELIVERABLE_HELP[d] for d in Deliverable},
                "question_kinds": [k.value for k in QuestionKind],
                "webhook_events": ["question.created", "request.status_changed", "request.completed", "notice.created"],
                "webhook_signature": "X-POA-Signature: sha256=hex(HMAC_SHA256(sha256('poa-webhook:'+token), timestamp + '.' + body)); "
                                     "X-POA-Timestamp: unix seconds",
                "subagents": REQUESTER_SUBAGENTS}

    # ------------------------------------------------------------------ requests
    @app.post("/v1/requests", tags=TAG, status_code=201)
    def submit(req: SubmitRequest, request: Request, authorization: str | None = Header(None)):
        """Submit requirements. Leave `deliverables` empty and POA asks which outputs you want."""
        client = client_of(authorization)
        if not req.text.strip() and req.data is None and not req.files:
            raise HTTPException(422, "send requirements as text, data (JSON) or files")
        if req.callback_url and (problem := cl.callback_problem(req.callback_url)):
            raise HTTPException(422, problem)
        if req.idempotency_key:                          # same client + same key = the same request
            for r in p.store.runs():
                rq = settings_of(p, r["id"])
                if rq.get("client") == client and rq.get("idempotency_key") == req.idempotency_key:
                    return JSONResponse(view(r["id"], base(request)), status_code=200)
        files, total = [], 0
        up = p.home / "uploads" / uuid.uuid4().hex[:12]
        for f in req.files:
            try:
                raw = base64.b64decode(f.content_base64, validate=True)
            except ValueError:
                raise HTTPException(422, f"{f.filename}: content_base64 is not valid base64")
            total += len(raw)
            if total > MAX_UPLOAD:
                raise HTTPException(413, f"files exceed {MAX_UPLOAD:,} bytes")
            up.mkdir(parents=True, exist_ok=True)
            dest = up / Path(f.filename).name
            dest.write_bytes(raw)
            files.append(dest)
        if req.data is not None:
            up.mkdir(parents=True, exist_ok=True)
            dest = up / "api-payload.json"
            dest.write_text(json.dumps(req.data, indent=1, ensure_ascii=False), encoding="utf-8")
            files.append(dest)
        rid = guard(p.start, req.title, files, [req.text] if req.text.strip() else [], None, "", None, None,
                    f"api:{client}", req.requested_by or client, SourceKind.TEXT)
        settings = p.settings(rid)
        settings["requester_api"] = {"client": client, "callback_url": req.callback_url, "external_ref": req.external_ref,
                                     "requested_by": req.requested_by, "idempotency_key": req.idempotency_key,
                                     "base_url": base(request),
                                     "deliverables": sorted({d.value for d in req.deliverables} | {"summary"}) if req.deliverables else None}
        p.store.put(rid, "run_settings", settings)
        liaison.sync(p, rid, base(request))
        kick(rid)
        out = view(rid, base(request))
        if os.environ.get("POA_SERVERLESS") == "1":
            out["links"]["step"] = f"{base(request)}/v1/requests/{rid}/step"
        return out

    @app.get("/v1/requests", tags=TAG)
    def list_requests(request: Request, authorization: str | None = Header(None)):
        client = client_of(authorization)
        rows = [r for r in p.store.runs() if settings_of(p, r["id"]).get("client") == client]
        return [{"request_id": r["id"], "title": r["title"], "status": r["status"], "created_at": r["created_at"],
                 "external_ref": settings_of(p, r["id"]).get("external_ref")} for r in rows]

    @app.get("/v1/requests/{rid}", tags=TAG)
    def get_request(rid: str, request: Request, authorization: str | None = Header(None)):
        own(rid, client_of(authorization))
        liaison.sync(p, rid, base(request))
        return view(rid, base(request))

    @app.post("/v1/requests/{rid}/step", tags=TAG)
    def step(rid: str, request: Request, authorization: str | None = Header(None)):
        """Serverless hosts: advance the request by one stage (the dashboard does this while a run page is open)."""
        own(rid, client_of(authorization))
        kick(rid)
        try:                                              # reuse the dashboard's bounded step where it exists
            for route in app.routes:
                if getattr(route, "path", "") == "/api/runs/{rid}/step":
                    route.endpoint(rid)
                    break
        except HTTPException:
            pass
        liaison.sync(p, rid, base(request))
        return view(rid, base(request))

    @app.post("/v1/requests/{rid}/cancel", tags=TAG)
    def cancel(rid: str, request: Request, body: dict = Body(default={}), authorization: str | None = Header(None)):
        client = client_of(authorization)
        own(rid, client)
        guard(p.cancel_run, rid, f"api:{client}", str(body.get("reason") or "cancelled by the requester")[:500])
        liaison.sync(p, rid, base(request))
        return view(rid, base(request))

    # ------------------------------------------------------------------ two-way conversation
    @app.get("/v1/requests/{rid}/questions", tags=TAG)
    def questions(rid: str, request: Request, status: str = Query("open", pattern="^(open|all)$"),
                  authorization: str | None = Header(None)):
        own(rid, client_of(authorization))
        liaison.sync(p, rid, base(request))
        qs = liaison.question_view(p, rid, base(request))
        return [q.model_dump(mode="json") for q in qs if status == "all" or q.status == "open"]

    @app.post("/v1/requests/{rid}/answers", tags=TAG)
    def answer(rid: str, ans: AnswerRequest, request: Request, authorization: str | None = Header(None)):
        """Answer an open question with a structured `answer` (see its answer_schema) or free `text`."""
        client = client_of(authorization)
        own(rid, client)
        q = next((x for x in liaison.question_view(p, rid, base(request)) if x.id == ans.question_id), None)
        if q is None:
            raise HTTPException(404, f"question {ans.question_id} not found")
        if q.status != "open":
            raise HTTPException(409, f"question {q.id} is {q.status}; fetch the open questions again")
        actor = f"api:{client}" + (f" ({ans.answered_by[:80]})" if ans.answered_by else "")
        try:
            structured = interpreter.interpret(p, rid, q, ans)
            outcome = interpreter.apply(p, rid, q, structured, actor, guard)
        except interpreter.AnswerError as e:
            interpreter.record(p, rid, q, ans, False, str(e), actor)
            liaison.sync(p, rid, base(request))
            return JSONResponse({"accepted": False, "question_id": q.id, "message": str(e), "request": view(rid, base(request))},
                                status_code=422)
        interpreter.record(p, rid, q, ans, True, outcome, actor)
        kick(rid)
        liaison.sync(p, rid, base(request))
        return {"accepted": True, "question_id": q.id, "outcome": outcome, "interpreted": structured if ans.text else None,
                "request": view(rid, base(request))}

    @app.get("/v1/requests/{rid}/messages", tags=TAG)
    def conversation(rid: str, request: Request, after: str = "", authorization: str | None = Header(None)):
        """The two-way conversation log (questions, answers, notices, status changes): poll with ?after=<last id>."""
        own(rid, client_of(authorization))
        liaison.sync(p, rid, base(request))
        return [m.model_dump(mode="json") for m in liaison.messages(p, rid) if not after or m.id > after]

    @app.put("/v1/requests/{rid}/deliverables", tags=TAG)
    def deliverables(rid: str, request: Request, body: dict = Body(...), authorization: str | None = Header(None)):
        """Choose or change the outputs you want (same as answering the `deliverables` question)."""
        own(rid, client_of(authorization))
        wanted = body.get("deliverables") or []
        known = {d.value for d in Deliverable}
        if not isinstance(wanted, list) or not wanted or set(wanted) - known:
            raise HTTPException(422, f"deliverables must be a non-empty list of {sorted(known)}")
        interpreter.set_deliverables(p, rid, sorted(set(wanted) | {"summary"}))
        liaison.sync(p, rid, base(request))
        return view(rid, base(request))

    # ------------------------------------------------------------------ outputs
    @app.get("/v1/requests/{rid}/outputs", tags=TAG)
    def outputs(rid: str, request: Request, include: str = "", authorization: str | None = Header(None)):
        """The outputs you selected (or `?include=plan,design,…` to ask for specific ones)."""
        own(rid, client_of(authorization))
        known = {d.value for d in Deliverable}
        if include:
            wanted = {x.strip() for x in include.split(",") if x.strip()}
            if wanted - known:
                raise HTTPException(422, f"unknown deliverables {sorted(wanted - known)}")
            wanted |= {"summary"}
        else:
            wanted = packager.selected(p, rid)
            if wanted is None:
                out = packager.build(p, rid, {"summary"}, base(request))
                out["deliverables_pending"] = True
                out["message"] = "Tell POA which outputs you need: answer question Q-deliverables or PUT /deliverables"
                return out
        return packager.build(p, rid, wanted, base(request))

    @app.get("/v1/requests/{rid}/designs/{key}/v{n}/preview", tags=TAG, response_class=HTMLResponse)
    def preview(rid: str, key: str, n: int, authorization: str | None = Header(None)):
        """The interactive design preview (simulated data), served sandboxed with a no-network CSP."""
        own(rid, client_of(authorization))
        from .design_api import PREVIEW_CSP
        dv = next((x for x in p.design_versions(rid, key) if x.version == n), None)
        if dv is None:
            raise HTTPException(404, "design version not found")
        return HTMLResponse(dv.output.preview_html, headers={"Content-Security-Policy": PREVIEW_CSP, "X-Content-Type-Options": "nosniff",
                                                             "Referrer-Policy": "no-referrer", "Cache-Control": "no-store"})

    @app.get("/v1/requests/{rid}/designs/{key}/v{n}/image", tags=TAG)
    def image(rid: str, key: str, n: int, width: int = Query(1440, ge=320, le=1920), authorization: str | None = Header(None)):
        """PNG screenshot of a design version. Rendered on first request where a browser is available, then stored."""
        own(rid, client_of(authorization))
        png, how = packager.get_image(p, rid, key, n, width)
        if png is None:
            raise HTTPException(404 if "not found" in how else 503, how)
        return Response(png, media_type="image/png", headers={"Cache-Control": "private, max-age=3600", "X-POA-Image": how})
