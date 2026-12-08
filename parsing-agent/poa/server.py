"""POA API + dashboard. Local tool: binds to 127.0.0.1 by default and has no login; put it behind your SSO
proxy before exposing it. Mutating requests take the acting user from the `X-POA-Actor` header.

Connectors (MP §3.1): POST /api/intake accepts requirements from Mochi, Granola, ticket systems or any
other client. Agents return results with POST /api/runs/{run}/tasks/{key}/result.
Secrets: POA_INTAKE_TOKEN (intake) and agent tokens with scopes (poa.integrations.agent_auth; the shared
POA_AGENT_TOKEN still works until POA_AGENT_TOKEN_RETIRED=1), sent as `Authorization: Bearer <token>`.
Every response carries the C1 correlation headers (X-POA-Request-Id, X-POA-Task-Key, ...).
"""
from __future__ import annotations

import base64
import json
import os
import tempfile
import threading
import time
import traceback
import uuid
from pathlib import Path

from fastapi import Body, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from typing import Any

from pydantic import BaseModel

from . import metrics
from .contracts import (AgentResult, Decision, FailureRecord, GapReport, IntakeVerification, Plan, RequirementSet,
                        SourceKind, TaskContract, Verification)
from .intake.normalize import IntakeError
from .pipeline import Pipeline, SourceSet, WorkflowError
from .report import build_report

STATIC = Path(__file__).parent / "static"
LEASE_SECONDS = 330                     # a stage (one model call) always finishes well inside this
STAGE_STATUSES = {"INTAKE_DONE", "REQUIREMENTS_ACCEPTED", "SCOPE_CONFIRMED", "PROJECT_CONFIRMED", "MEMORY_CHECKED",
                  "GAP_ANALYSED", "PLAN_APPROVED"}
EXEC_STATUSES = {"CONTRACTS_ISSUED", "EXECUTING"}
CHANNEL_KIND = {"mochi": SourceKind.TEXT, "chat": SourceKind.TEXT, "granola": SourceKind.TRANSCRIPT,
                "transcript": SourceKind.TRANSCRIPT, "email": SourceKind.EMAIL, "ticket": SourceKind.TEXT}


class IntakeFile(BaseModel):
    filename: str                       # the extension and the content decide which parser sub-agent reads it
    content_base64: str


class IntakeRequest(BaseModel):
    source: str = "api"                 # mochi | granola | email | ticket | chat | api
    title: str
    text: str = ""                      # free text (chat, notes, transcript)
    data: Any = None                    # structured requirements as JSON (any shape: list, object, export)
    files: list[IntakeFile] = []        # documents in any supported format
    project_archive: IntakeFile | None = None   # the existing project as a .zip (for gap analysis)
    project_repo: str = ""              # or a public GitHub repository URL
    project_path: str = ""
    requester: str = ""
    approval_mode: str | None = None
    test_command: str | None = None
    flow: str | None = None             # "team": the team pipeline (scope, project, memory agent, TDRF hand-off)


class Worker:
    """Background orchestration: advances stage work and ticks executing runs. Each run has its own lock, so the
    state machine never runs twice against the same run, while different runs progress in parallel (bounded pool:
    POA_MAX_PARALLEL_RUNS, default 3) and the dashboard stays responsive."""

    def __init__(self, p: Pipeline, interval: float = 3.0, max_runs: int | None = None):
        from concurrent.futures import ThreadPoolExecutor
        self.p, self.interval = p, interval
        self._meta = threading.Lock()
        self._locks: dict[str, threading.RLock] = {}
        self._inflight: set[str] = set()
        self.pool = ThreadPoolExecutor(max_workers=max_runs or int(os.environ.get("POA_MAX_PARALLEL_RUNS", "3")),
                                       thread_name_prefix="poa-run")
        self.jobs_pool = ThreadPoolExecutor(max_workers=int(os.environ.get("POA_MAX_AGENT_JOBS", "6")),
                                            thread_name_prefix="poa-agent")
        self._jobs: set = set()
        self.errors: dict[str, str] = {}
        self._stop = threading.Event()
        self.thread = threading.Thread(target=self._loop, daemon=True, name="poa-worker")

    def lock_for(self, rid: str) -> threading.RLock:
        with self._meta:
            return self._locks.setdefault(rid, threading.RLock())

    def submit(self, rid: str) -> None:
        """Schedule one step for a run unless one is already queued or running."""
        with self._meta:
            if rid in self._inflight:
                return
            self._inflight.add(rid)

        def run():
            try:
                self.step(rid)
            finally:
                with self._meta:
                    self._inflight.discard(rid)
        self.pool.submit(run)

    def start(self):
        try:
            interrupted = self.p.recover_interrupted()
            if interrupted:
                print(f"POA: {len(interrupted)} task(s) interrupted by the restart will be retried: {interrupted}")
        except Exception as e:  # never prevent the server from starting
            print(f"POA: restart recovery failed: {e}")
        self.thread.start()

    def stop(self):
        self._stop.set()

    def step(self, rid: str, wait: float = 60.0) -> None:
        """One orchestration step. State changes happen under the run lock; slow in-process agent executions run
        after the lock is released, so human actions on the run are never stuck behind a model call."""
        jobs: list = []
        lock = self.lock_for(rid)
        if not lock.acquire(timeout=wait):     # bounded wait: a busy run is retried by the next tick, never forever
            return
        owner = f"worker-{os.getpid()}-{threading.get_ident()}"
        try:
            # the in-process lock covers this process; the database lease covers other POA processes on the same DB
            if not self.p.store.try_lease(rid, owner, LEASE_SECONDS):
                return
            try:
                status = self.p.store.run(rid)["status"]
                if status in STAGE_STATUSES:
                    self.p.advance(rid)
                    status = self.p.store.run(rid)["status"]
                if status in EXEC_STATUSES:
                    self.p.tick(rid, defer=jobs, verify_limit=1)
                self.errors.pop(rid, None)
            except Exception as e:  # keep the worker alive; surface the error on the run
                self._error(rid, e)
            finally:
                self.p.store.release_lease(rid, owner)
        finally:
            lock.release()
        try:
            self.p.integrations.sync(rid)         # Jira / Flight Control: idempotent, throttled, never fatal
        except Exception:
            pass
        for job in jobs:                       # each slow agent job runs on its own; the run keeps ticking meanwhile
            fut = self.jobs_pool.submit(self._run_job, rid, *job)
            with self._meta:
                self._jobs.add(fut)
            fut.add_done_callback(lambda f: self._jobs.discard(f))

    def _run_job(self, rid: str, key: str, attempt: int, contract, agent) -> None:
        from .adapters import DispatchOutcome, adapter_for
        try:
            res = adapter_for(agent, self.p.llm).dispatch(contract, agent, self.p.home)
        except Exception as e:
            res = DispatchOutcome(False, f"{type(e).__name__}: {e}", transient=True)
        with self.lock_for(rid):
            self.p.store.log_event(rid, f"task:{key}", agent.id, res.detail)
            if not res.accepted:
                self.p.dispatch_failed(rid, key, attempt, res.detail, res.transient)
        self.submit(rid)                       # collect and verify the result promptly

    def drain(self, timeout: float = 120) -> None:
        """Wait until no agent job is running (tests, graceful shutdown)."""
        import concurrent.futures
        with self._meta:
            pending = list(self._jobs)
        if pending:
            concurrent.futures.wait(pending, timeout=timeout)

    def _error(self, rid: str, e: Exception) -> None:
        msg = f"{type(e).__name__}: {e}"
        if self.errors.get(rid) != msg:
            self.errors[rid] = msg
            self.p.store.log_event(rid, "run", "system", f"error: {msg}"[:2000],
                                   {"trace": traceback.format_exc()[-3000:]})

    def _loop(self):
        while not self._stop.is_set():
            for r in self.p.store.runs():
                if r["waiting_for"] and Path(r["waiting_for"]).exists() and not Path(
                        r["waiting_for"].replace(".request.md", ".response.json")).exists():
                    continue                          # waiting for a handoff answer
                if r["status"] in STAGE_STATUSES | EXEC_STATUSES and r["id"] not in self.errors:
                    self.submit(r["id"])
            try:
                self.p.flow.tick()                # team pipeline: outbox, flow monitor, resolver
            except Exception as e:  # noqa: BLE001 - the loop must survive
                traceback.print_exception(e)
            self._stop.wait(self.interval)


import contextvars

_current_user: contextvars.ContextVar[str | None] = contextvars.ContextVar("poa_user", default=None)


def _users() -> dict[str, str]:
    """POA_DASHBOARD_USERS="alice:token1,bob:token2" -> {name: token}. Empty = no login (localhost use).
    POA_DASHBOARD_USERS_EXTRA has the same shape and adds users without touching the main list (for example a
    temporary test login): the main list is a write-only secret, so editing it means retyping every user."""
    out = {}
    raw = ",".join(os.environ.get(k, "") for k in ("POA_DASHBOARD_USERS_EXTRA", "POA_DASHBOARD_USERS"))
    for pair in raw.split(","):
        if ":" in pair:
            name, token = pair.split(":", 1)
            if name.strip() and token.strip():
                out[name.strip()] = token.strip()
    return out


def _sign(name: str, token: str) -> str:
    import hashlib
    import hmac
    return name + "." + hmac.new(token.encode(), f"poa-session:{name}".encode(), hashlib.sha256).hexdigest()


SERVERLESS_UPLOAD_LIMIT = 4_000_000     # Vercel functions accept request bodies up to 4.5 MB
GUARD_WAIT_SECONDS = 20                 # a human action waits at most this long for a busy run, then gets 409


def create_app(p: Pipeline, start_worker: bool = True) -> FastAPI:
    """`POA_SERVERLESS=1` (Vercel and similar hosts): no background thread survives a request, so the dashboard and
    clients drive the run with POST /api/runs/{id}/step - one stage per call, guarded by a database lease so two
    callers never run the same stage twice."""
    serverless = os.environ.get("POA_SERVERLESS") == "1"
    start_worker = start_worker and not serverless
    app = FastAPI(title="POA — Parsing & Orchestration Agent", version="0.4.0")
    worker = Worker(p)
    app.state.worker = worker
    if start_worker:
        @app.on_event("startup")
        def _start():
            worker.start()

        @app.on_event("shutdown")
        def _stop():
            worker.stop()

    users = _users()
    # Connector endpoints skip the dashboard login when they have their own token. On a public (serverless) host they
    # are open only with that token; otherwise they need a dashboard login too.
    intake_open = not serverless or bool(os.environ.get("POA_INTAKE_TOKEN"))
    callback_open = not serverless or p.agent_auth.configured()
    OPEN = ("/api/login", "/api/me") + (("/api/intake",) if intake_open else ())

    def session_user(request: Request) -> str | None:
        import hmac
        auth = request.headers.get("authorization", "")
        if auth.startswith("Bearer "):
            tok = auth[7:]
            return next((n for n, t in users.items() if hmac.compare_digest(t, tok)), None)
        cookie = request.cookies.get("poa_session", "")
        name = cookie.split(".", 1)[0]
        if name in users and hmac.compare_digest(cookie, _sign(name, users[name])):
            return name
        return None

    from .integrations import correlation as c1
    from .integrations.agent_auth import required_scope

    @app.middleware("http")
    async def require_login(request: Request, call_next):
        path = request.url.path
        corr = c1.from_path(path, request.headers)
        c1.bind(corr)                               # C1: logs and outbound calls made for this request carry it
        scope = required_scope(request.method, path)
        principal = p.agent_auth.authenticate(request.headers.get("authorization")) if scope else None
        request.state.agent = principal
        if principal is not None and not principal.can(scope):
            return JSONResponse({"detail": f"agent '{principal.name}' lacks scope '{scope}'"}, status_code=403,
                                headers=corr.headers())
        if principal is None and users and path.startswith("/api/") and not path.startswith(OPEN) \
                and not (callback_open and path.endswith("/result")) and not path.startswith("/api/inbound/"):
            user = session_user(request)
            if not user:
                return JSONResponse({"detail": "login required"}, status_code=401, headers=corr.headers())
            request.state.user = user
            _current_user.set(user)                 # per-request; copied into the threadpool that runs the endpoint
        response = await call_next(request)
        for k, v in corr.headers().items():
            response.headers.setdefault(k, v)
        return response

    @app.get("/api/me")
    def me(request: Request):
        return {"auth": bool(users), "user": session_user(request) if users else None,
                "mode": "serverless" if serverless else "worker",
                "max_upload_bytes": SERVERLESS_UPLOAD_LIMIT if serverless else 25_000_000,
                "project_scan": not serverless, "project_archive": True}

    @app.post("/api/login")
    def login(request: Request, body: dict = Body(...)):
        import hmac
        from fastapi import Response
        tok = str(body.get("token", ""))
        name = next((n for n, t in users.items() if hmac.compare_digest(t, tok)), None)
        if not users or not name:
            raise HTTPException(401, "invalid token")
        resp = JSONResponse({"user": name})
        https = request.headers.get("x-forwarded-proto", request.url.scheme) == "https"
        resp.set_cookie("poa_session", _sign(name, users[name]), httponly=True, samesite="strict", max_age=12 * 3600,
                        secure=https)
        return resp

    @app.post("/api/logout")
    def logout():
        resp = JSONResponse({"ok": True})
        resp.delete_cookie("poa_session")
        return resp

    def actor(x_poa_actor: str | None) -> str:
        # with login enabled the acting user is the authenticated one; the header is ignored
        if users:
            return _current_user.get() or "unknown"
        return (x_poa_actor or os.environ.get("POA_ACTOR") or "dashboard-user")[:80]

    def kick(rid: str):
        if not serverless:                         # serverless: the caller drives the run with /step
            worker.submit(rid)

    def guard(fn, *a):
        """Run a mutating action under the run's own lock (first argument is the run id, except for new runs)."""
        rid = a[0] if a and isinstance(a[0], str) and a[0].startswith("RUN-") else None
        try:
            if rid:
                lock = worker.lock_for(rid)
                if not lock.acquire(timeout=GUARD_WAIT_SECONDS):      # bounded wait: no request hangs forever
                    raise HTTPException(409, f"{rid} is busy (a model call is in progress); try again in a moment")
                try:
                    return fn(*a)
                finally:
                    lock.release()
            return fn(*a)
        except WorkflowError as e:
            raise HTTPException(409, str(e))
        except IntakeError as e:
            raise HTTPException(422, str(e))

    def check_token(env: str, authorization: str | None):
        token = os.environ.get(env)
        if token and authorization != f"Bearer {token}":
            raise HTTPException(401, "invalid token")

    # ------------------------------------------------------------------ read API
    @app.get("/api/overview")
    def overview():
        return metrics.overview(p)

    @app.get("/api/runs")
    def runs():
        return [metrics.run_summary(p, r["id"]) for r in p.store.runs()]

    @app.get("/api/runs/{rid}")
    def run_detail(rid: str):
        try:
            summary = metrics.run_summary(p, rid)
        except Exception:
            raise HTTPException(404, "run not found")
        src = p.store.get(rid, "sources", SourceSet)
        reqs = p.store.get(rid, "requirements", RequirementSet)
        gap = p.store.get(rid, "gap", GapReport)
        plan = p.store.get(rid, "plan", Plan)
        dump = lambda m: m.model_dump(mode="json") if m else None
        tasks = []
        for t in p.store.tasks(rid):
            c = p.store.get(rid, f"contract:{t['key']}", TaskContract, version=t["contract_version"] or None)
            r = p.store.get(rid, f"result:{t['key']}", AgentResult)
            v = p.store.get(rid, f"verification:{t['key']}", Verification)
            tasks.append({**t, "contract": c.model_dump(mode="json") if c else None,
                          "result": r.model_dump(mode="json") if r else None,
                          "verification": v.model_dump(mode="json") if v else None})
        iv = p.store.get(rid, "intake_verification", IntakeVerification)
        error = (p._latest_dict(rid, "run_error") or {}).get("message", "") if serverless else worker.errors.get(rid, "")
        return {"run": summary, "settings": p.settings(rid), "error": error, "mode": "serverless" if serverless else "worker",
                "intake_verification": dump(iv),
                "change_impact": p._latest_dict(rid, "change_impact") if p.settings(rid).get("change") else None,
                "sources": [{"id": d.id, "kind": d.kind.value, "title": d.title, "segments": len(d.segments),
                             "parser": d.metadata.get("parser", ""), "routed": d.metadata.get("routed", ""),
                             "warnings": d.warnings, "metadata": d.metadata} for d in (src.documents if src else [])],
                "requirements": dump(reqs), "gap": dump(gap), "plan": dump(plan), "tasks": tasks,
                "failures": [f.model_dump(mode="json") for f in p.failures(rid)],
                "decisions": [d.model_dump(mode="json") for d in p.store.get_all(rid, "decision", Decision)],
                "usage": p.store.llm_usage(rid)}

    @app.get("/api/runs/{rid}/events")
    def run_events(rid: str):
        return p.store.events(rid)

    @app.get("/api/runs/{rid}/report", response_class=PlainTextResponse)
    def run_report(rid: str):
        return build_report(p.store, rid)

    @app.get("/api/runs/{rid}/segments")
    def segments(rid: str):
        src = p.store.get(rid, "sources", SourceSet)
        return {s.id: {"anchor": s.anchor, "text": s.text} for d in (src.documents if src else []) for s in d.segments}

    @app.get("/api/runs/{rid}/sources/{doc_id}/raw")
    def raw_source(rid: str, doc_id: str):
        """The untouched original of a source document (provenance: every segment anchor points into this)."""
        from fastapi.responses import Response
        src = p.store.get(rid, "sources", SourceSet)
        doc = next((d for d in (src.documents if src else []) if d.id == doc_id), None)
        data = p.raw_bytes(doc) if doc else None
        if data is None:
            raise HTTPException(404, "source not found")
        name = doc.metadata.get("filename", doc.id).replace('"', "")
        return Response(data, media_type="application/octet-stream",
                        headers={"Content-Disposition": f'attachment; filename="{name}"'})

    @app.get("/api/formats")
    def formats():
        from .intake.parsers import formats as fmts
        return fmts()

    @app.get("/api/subagents")
    def subagents():
        from .subagents import overview as sub_overview
        return sub_overview(p)

    @app.get("/api/agents")
    def agents():
        return metrics.agent_stats(p)

    @app.get("/api/failures")
    def failures():
        return metrics.all_failures(p)

    @app.get("/api/knowledge")
    def knowledge(project: str | None = None):
        return p.knowledge.list(project)

    @app.get("/api/llm-calls")
    def llm_calls():
        out = []
        for r in p.store.runs():
            out += [{k: v for k, v in u.items() if k != "response"} | {"run_title": r["title"]} for u in p.store.llm_usage(r["id"])]
        return sorted(out, key=lambda x: x["ts"], reverse=True)

    @app.get("/api/evals/parsing")
    def parsing_eval():
        """Deterministic parsing benchmark of the parser sub-agents and the parse verifier (no model, ~1 s)."""
        from .evals_parsing import run_parsing_eval
        return run_parsing_eval()

    @app.get("/api/evals")
    def evals():
        d = p.home / "evals"
        files = sorted(d.glob("*.json")) if d.exists() else []
        import json as _json
        return _json.loads(files[-1].read_text(encoding="utf-8")) if files else None

    # ------------------------------------------------------------------ intake
    def save_uploads(items: list[tuple[str, bytes]]) -> list[Path]:
        up = p.home / "uploads" / uuid.uuid4().hex[:12]
        paths = []
        for name, data in items:
            name = Path(name.replace("\\", "/")).name or "upload.txt"
            up.mkdir(parents=True, exist_ok=True)
            dest = up / name
            n = 1
            while dest.exists():                      # two uploads with the same name keep both
                n += 1
                dest = up / f"{Path(name).stem}-{n}{Path(name).suffix}"
            dest.write_bytes(data)
            paths.append(dest)
        return paths

    def project_archive(zip_name: str, zip_data: bytes | None, repo: str):
        """The existing project as an uploaded .zip or a public GitHub repository (works on every host)."""
        from .intel.archive import ArchiveError, from_github, from_upload
        try:
            if zip_data and repo.strip():
                raise HTTPException(400, "give either a project .zip or a GitHub URL, not both")
            if zip_data:
                return from_upload(zip_data, zip_name or "project.zip")
            if repo.strip():
                from .intel.codecommit import from_codecommit, is_codecommit
                return from_codecommit(repo.strip()) if is_codecommit(repo) else from_github(repo.strip())
        except ArchiveError as e:
            raise HTTPException(422, f"project: {e}")
        return None

    def check_project_path(project_path: str) -> Path | None:
        if not project_path.strip():
            return None
        if serverless:
            raise HTTPException(400, "this hosted POA has no access to local project folders; upload the project as a "
                                     ".zip or give its GitHub URL instead")
        root = Path(project_path)
        if not root.is_dir():
            raise HTTPException(400, f"project path not found: {project_path}")
        return root

    @app.post("/api/parse")
    async def parse_preview(text: str = Form(""), files: list[UploadFile] = File(default=[])):
        """Dry run of the intake layer: which parser sub-agent reads each file, what it extracted, and what the parse
        verifier found. Nothing is stored and no model is called."""
        from .intake.normalize import parse_bytes
        from .intake.parsers import BY_ID
        from .intake.verify_parse import verify_document
        out = []
        with tempfile.TemporaryDirectory() as tmp:
            items = [(f.filename, await f.read()) for f in files if f.filename]
            if text.strip():
                items.append(("pasted text.txt", text.encode("utf-8")))
            for i, (name, data) in enumerate(items, 1):
                try:
                    doc = parse_bytes(data, name, i, Path(tmp))
                except IntakeError as e:
                    out.append({"filename": name, "error": str(e)})
                    continue
                v = verify_document(doc, data)
                agent = BY_ID.get(doc.metadata.get("parser", ""))
                out.append({"filename": name, "document_id": doc.id, "kind": doc.kind.value,
                            "parser": doc.metadata.get("parser"), "parser_name": agent.name if agent else "",
                            "routed": doc.metadata.get("routed", ""), "bytes": len(data), "segments": len(doc.segments),
                            "sample": [{"id": x.id, "anchor": x.anchor, "text": x.text[:240]} for x in doc.segments[:8]],
                            "warnings": doc.warnings,
                            "metadata": {k: v for k, v in doc.metadata.items() if k not in ("filename", "routed", "parser")},
                            "verification": v.model_dump(mode="json")})
        return {"documents": out}

    @app.post("/api/runs")
    async def create_run(request: Request, title: str = Form(...), project_path: str = Form(""),
                         text: str = Form(""), approval_mode: str = Form(""), test_command: str = Form(""),
                         files: list[UploadFile] = File(default=[]), project_zip: UploadFile | None = File(None),
                         project_repo: str = Form(""), flow: str = Form(""), x_poa_actor: str | None = Header(None)):
        if flow not in ("", "team", "internal"):
            raise HTTPException(422, "flow must be 'team' or 'internal'")
        paths = save_uploads([(f.filename, await f.read()) for f in files if f.filename])
        root = check_project_path(project_path)
        archive = project_archive(project_zip.filename if project_zip else "",
                                  await project_zip.read() if project_zip and project_zip.filename else None, project_repo)
        if root and archive:
            raise HTTPException(400, "give either a project folder or a project archive, not both")
        rid = guard(lambda *a: p.start(*a, project_archive=archive, flow=flow or None), title, paths, [text] if text.strip() else [], root,
                    "", approval_mode or None, test_command or None, "dashboard", actor(x_poa_actor))
        kick(rid)
        return {"run_id": rid}

    @app.post("/api/intake")
    def intake(req: IntakeRequest, authorization: str | None = Header(None)):
        """Connector entry point for Mochi, Granola, ticket systems and other clients."""
        check_token("POA_INTAKE_TOKEN", authorization)
        root = check_project_path(req.project_path)
        if not req.text.strip() and req.data is None and not req.files:
            raise HTTPException(422, "send requirements as text, data (JSON) or files")
        items = []
        for f in req.files:
            try:
                items.append((f.filename, base64.b64decode(f.content_base64, validate=True)))
            except ValueError:
                raise HTTPException(422, f"{f.filename}: content_base64 is not valid base64")
        if req.data is not None:
            items.append((f"{req.source.lower() or 'api'}-payload.json",
                          json.dumps(req.data, indent=1, ensure_ascii=False).encode("utf-8")))
        kind = CHANNEL_KIND.get(req.source.lower(), SourceKind.TEXT)
        zip_data = None
        if req.project_archive is not None:
            try:
                zip_data = base64.b64decode(req.project_archive.content_base64, validate=True)
            except ValueError:
                raise HTTPException(422, "project_archive.content_base64 is not valid base64")
        archive = project_archive(req.project_archive.filename if req.project_archive else "", zip_data, req.project_repo)
        if root and archive:
            raise HTTPException(400, "give either project_path or a project archive, not both")
        if req.flow not in (None, "team", "internal"):
            raise HTTPException(422, "flow must be 'team' or 'internal'")
        rid = guard(lambda *a: p.start(*a, project_archive=archive, flow=req.flow), req.title, save_uploads(items),
                    [req.text] if req.text.strip() else [], root, "", req.approval_mode, req.test_command,
                    req.source.lower(), req.requester, kind)
        kick(rid)
        out = {"run_id": rid, "status": p.store.run(rid)["status"], "status_url": f"/api/runs/{rid}"}
        if serverless:
            out["step_url"] = f"/api/runs/{rid}/step"
        return out

    # ------------------------------------------------------------------ human decisions
    @app.post("/api/runs/{rid}/clarify")
    def clarify(rid: str, body: dict = Body(...), x_poa_actor: str | None = Header(None)):
        guard(p.clarify, rid, body.get("answers", ""), actor(x_poa_actor))
        kick(rid)
        return {"ok": True}

    @app.post("/api/runs/{rid}/accept-intake")
    def accept_intake(rid: str, body: dict = Body(...), x_poa_actor: str | None = Header(None)):
        guard(p.accept_intake, rid, actor(x_poa_actor), body.get("reason", ""))
        kick(rid)
        return {"ok": True}

    @app.post("/api/runs/{rid}/step")
    def step(rid: str):
        """Advance the run by one stage (serverless hosts). Safe to call repeatedly and concurrently."""
        try:
            status = p.store.run(rid)["status"]
        except Exception:
            raise HTTPException(404, "run not found")
        if not serverless:
            kick(rid)
            return {"status": status, "busy": False, "more": False}
        owner = uuid.uuid4().hex
        if not p.store.try_lease(rid, owner, LEASE_SECONDS):
            return {"status": status, "busy": True, "more": True}
        try:
            p.materialize_project(rid)                 # the scratch disk does not survive between invocations
            if status in STAGE_STATUSES:
                p.advance(rid, max_steps=1)
            elif status in EXEC_STATUSES:
                p.tick(rid, verify_limit=1)
            if (p._latest_dict(rid, "run_error") or {}).get("message"):
                p.store.put(rid, "run_error", {"message": ""})
        except Exception as e:
            msg = f"{type(e).__name__}: {e}"
            p.store.put(rid, "run_error", {"message": msg[:2000]})
            p.store.log_event(rid, "run", "system", f"error: {msg}"[:2000], {"trace": traceback.format_exc()[-3000:]})
        finally:
            p.store.release_lease(rid, owner)
        try:
            p.integrations.sync(rid)
            if p.flow.enabled(rid):
                p.flow.dispatch(rid)              # team pipeline: send this request's due messages now
        except Exception:
            pass
        run = p.store.run(rid)
        error = (p._latest_dict(rid, "run_error") or {}).get("message", "")
        return {"status": run["status"], "busy": False, "error": error,
                "more": run["status"] in STAGE_STATUSES and not error and not run["waiting_for"]}

    @app.post("/api/runs/{rid}/accept-requirements")
    def accept_requirements(rid: str, body: dict = Body(...), x_poa_actor: str | None = Header(None)):
        guard(p.accept_requirements, rid, actor(x_poa_actor), body.get("reason", ""))
        kick(rid)
        return {"ok": True}

    @app.post("/api/runs/{rid}/approve")
    def approve(rid: str, body: dict = Body(default={}), x_poa_actor: str | None = Header(None)):
        guard(p.approve_plan, rid, actor(x_poa_actor), body.get("reason", ""), bool(body.get("accept_issues")))
        kick(rid)
        return {"ok": True}

    @app.post("/api/runs/{rid}/reject")
    def reject(rid: str, body: dict = Body(...), x_poa_actor: str | None = Header(None)):
        guard(p.reject_plan, rid, actor(x_poa_actor), body.get("feedback", ""))
        return {"ok": True}

    @app.post("/api/runs/{rid}/policy")
    def policy_override(rid: str, body: dict = Body(...), x_poa_actor: str | None = Header(None)):
        guard(p.set_override, rid, body.get("scope", ""), body.get("key", ""), body.get("mode", ""), actor(x_poa_actor))
        return {"ok": True}

    @app.post("/api/runs/{rid}/change")
    def change(rid: str, body: dict = Body(...), x_poa_actor: str | None = Header(None)):
        guard(p.change_requirements, rid, body.get("text", ""), actor(x_poa_actor))
        kick(rid)
        return {"ok": True}

    @app.post("/api/runs/{rid}/cancel")
    def cancel_run(rid: str, body: dict = Body(...), x_poa_actor: str | None = Header(None)):
        guard(p.cancel_run, rid, actor(x_poa_actor), body.get("reason", ""))
        return {"ok": True}

    @app.post("/api/runs/{rid}/resume")
    def resume(rid: str):
        worker.errors.pop(rid, None)
        if serverless and (p._latest_dict(rid, "run_error") or {}).get("message"):
            p.store.put(rid, "run_error", {"message": ""})
        kick(rid)
        return {"ok": True}

    @app.post("/api/runs/{rid}/tasks/{key}/{action}")
    def task_action(rid: str, key: str, action: str, request: Request, body: dict = Body(default={}),
                    x_poa_actor: str | None = Header(None)):
        if action == "result":                                         # agent callback
            agent = getattr(request.state, "agent", None)
            logged_in = bool(users) and getattr(request.state, "user", None)
            if agent is None and not logged_in and (serverless or p.agent_auth.configured()):
                raise HTTPException(401, "an agent token with scope result:write is required")
            try:
                result = AgentResult.model_validate(body)
            except ValueError as e:
                raise HTTPException(422, f"not a valid AgentResult: {e}")
            if (result.request_id and result.request_id != rid) or (result.task_key and result.task_key != key):
                raise HTTPException(409, f"result names {result.request_id or '-'}/{result.task_key or '-'}, posted to "
                                         f"{rid}/{key} (C1 mismatch)")
            p.integrations.deliver_result(rid, key, result, via=agent.caller if agent else "callback")
            kick(rid)
            return {"ok": True}
        if action == "reassign":
            guard(p.reassign_task, rid, key, body.get("agent_id", ""), actor(x_poa_actor), body.get("reason", ""))
            kick(rid)
            return {"ok": True}
        fn = {"retry": p.retry_task, "cancel": p.cancel_task, "accept": p.accept_task}.get(action)
        if fn is None:
            raise HTTPException(404, "unknown action")
        guard(fn, rid, key, actor(x_poa_actor), body.get("reason", ""))
        kick(rid)
        return {"ok": True}

    # ------------------------------------------------------------------ UI
    from .hub_api import register as register_hub                    # shared sub-agents (REST + MCP) and e-mail intake
    register_hub(app, p, worker, session_user, users, serverless, start_poller=start_worker)
    from .design_api import register as register_design              # UI/UX design review (preview, feedback)
    register_design(app, p, actor, guard, kick)
    from .requester_api import register as register_requester_api   # external requesters: /v1 (own client auth)
    register_requester_api(app, p, guard, kick)
    from .integrations_api import register as register_integrations  # Jira, pull requests, Flight Control, tokens
    register_integrations(app, p, actor, guard, kick, serverless)
    from .flow_api import register as register_flow                  # team pipeline: messages, questions, incidents
    register_flow(app, p, actor, guard, kick, users, serverless, session_user)

    app.mount("/static", StaticFiles(directory=STATIC), name="static")

    @app.get("/")
    def index():
        return FileResponse(STATIC / "index.html")

    @app.exception_handler(Exception)
    async def errors(_: Request, exc: Exception):
        return JSONResponse({"detail": f"{type(exc).__name__}: {exc}"}, status_code=500)

    return app
