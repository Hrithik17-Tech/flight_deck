"""Persistence (MP §15, §19). SQLAlchemy Core so the same code runs on SQLite (local/dev/tests) and
PostgreSQL (shared deployment) by changing the URL.

* artifacts: versioned, immutable JSON documents per run (sources, requirements, gap report, plan,
  contracts, results, decisions). A new version never overwrites an old one.
* tasks: current projection of each task; every change goes through `transition_task`, which
  enforces the state machine and appends to `events` in the same transaction.
* events: append-only audit log for runs and tasks.
* llm_calls: every model call with tokens, cost, latency and status; successful responses double as
  the call cache.
"""
from __future__ import annotations

import json
import secrets
from datetime import datetime, timezone
from typing import Any, TypeVar

from pydantic import BaseModel
from sqlalchemy import (JSON, Column, Float, Integer, LargeBinary, MetaData, String, Table, Text, UniqueConstraint,
                        create_engine, func, select, update)
from sqlalchemy.engine import Engine

from ..contracts import TaskState
from ..engine.states import check_transition

T = TypeVar("T", bound=BaseModel)
md = MetaData()

runs = Table("runs", md,
             Column("id", String(40), primary_key=True),
             Column("project_id", String(200), nullable=False),
             Column("title", String(300), nullable=False),
             Column("project_root", Text, nullable=False, default=""),
             Column("status", String(40), nullable=False),
             Column("approval_mode", String(40), nullable=False),
             Column("waiting_for", Text, nullable=False, default=""),
             Column("created_at", String(40), nullable=False),
             Column("updated_at", String(40), nullable=False))

artifacts = Table("artifacts", md,
                  Column("id", Integer, primary_key=True, autoincrement=True),
                  Column("run_id", String(40), nullable=False, index=True),
                  Column("kind", String(40), nullable=False),
                  Column("version", Integer, nullable=False),
                  Column("data", JSON, nullable=False),
                  Column("created_at", String(40), nullable=False),
                  UniqueConstraint("run_id", "kind", "version"))

tasks = Table("tasks", md,
              Column("id", String(80), primary_key=True),
              Column("run_id", String(40), nullable=False, index=True),
              Column("key", String(20), nullable=False),
              Column("plan_version", Integer, nullable=False),
              Column("state", String(30), nullable=False),
              Column("contract_version", Integer, nullable=False, default=0),
              Column("agent_id", String(100)),
              Column("attempts", Integer, nullable=False, default=0),
              Column("updated_at", String(40), nullable=False))

events = Table("events", md,
               Column("seq", Integer, primary_key=True, autoincrement=True),
               Column("run_id", String(40), nullable=False, index=True),
               Column("subject", String(120), nullable=False),
               Column("from_state", String(40), nullable=False, default=""),
               Column("to_state", String(40), nullable=False, default=""),
               Column("actor", String(100), nullable=False),
               Column("reason", Text, nullable=False, default=""),
               Column("evidence", JSON, nullable=False),
               Column("ts", String(40), nullable=False))

llm_calls = Table("llm_calls", md,
                  Column("id", Integer, primary_key=True, autoincrement=True),
                  Column("call_id", String(60), nullable=False, index=True),
                  Column("run_id", String(40), nullable=False),
                  Column("role", String(30), nullable=False),
                  Column("purpose", String(100), nullable=False),
                  Column("backend", String(30), nullable=False),
                  Column("model", String(60), nullable=False),
                  Column("status", String(20), nullable=False),
                  Column("input_tokens", Integer, nullable=False, default=0),
                  Column("output_tokens", Integer, nullable=False, default=0),
                  Column("cost_usd", Float, nullable=False, default=0.0),
                  Column("latency_ms", Integer, nullable=False, default=0),
                  Column("response", JSON),
                  Column("error", Text, nullable=False, default=""),
                  Column("ts", String(40), nullable=False))


knowledge = Table("knowledge", md,
                  Column("id", Integer, primary_key=True, autoincrement=True),
                  Column("project_id", String(200), nullable=False, index=True),
                  Column("kind", String(30), nullable=False),          # feature | decision | lesson | failure
                  Column("key", String(300), nullable=False),
                  Column("statement", Text, nullable=False),
                  Column("data", JSON, nullable=False),
                  Column("provenance", String(30), nullable=False),
                  Column("source", String(200), nullable=False),       # run / task / evidence reference
                  Column("version", Integer, nullable=False),
                  Column("status", String(20), nullable=False),        # ACTIVE | SUPERSEDED | CONFLICT
                  Column("created_at", String(40), nullable=False))


blobs = Table("blobs", md,                     # untouched raw sources by sha256 (needed where the disk is ephemeral)
              Column("sha256", String(64), primary_key=True),
              Column("filename", String(300), nullable=False),
              Column("size", Integer, nullable=False),
              Column("data", LargeBinary, nullable=False),
              Column("created_at", String(40), nullable=False))

leases = Table("leases", md,                   # one orchestration step per run at a time, across processes
               Column("run_id", String(40), primary_key=True),
               Column("owner", String(60), nullable=False),
               Column("until", Float, nullable=False))


mail_log = Table("mail_log", md,               # every e-mail POA received, processed at most once (Message-ID)
                 Column("message_id", String(300), primary_key=True),
                 Column("received_at", String(40), nullable=False),
                 Column("claimed_at", Float, nullable=False),
                 Column("channel", String(40), nullable=False),          # imap | webhook | upload
                 Column("sender", String(300), nullable=False),
                 Column("subject", Text, nullable=False),
                 Column("status", String(30), nullable=False),           # processing | done | held | ignored | rejected | error
                 Column("kind", String(40), nullable=False, default=""),
                 Column("run_id", String(40), nullable=False, default=""),
                 Column("detail", Text, nullable=False, default=""),
                 Column("raw_sha256", String(64), nullable=False, default=""))


def db_url(url: str) -> str:
    """Accept the URLs hosting platforms hand out (postgres://..., postgresql://...) and pick the psycopg 3 driver."""
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://"):]
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://"):]
    return url


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class NotFound(Exception):
    pass


class ConcurrentUpdate(Exception):
    """Another writer changed the same row first; the caller's view is stale."""


RETRIES = 6


def _retry(fn):
    """Optimistic concurrency: re-run a write that lost a race (unique-version clash or compare-and-swap miss).
    Bounded, with jittered backoff, so contention never turns into a livelock."""
    import random
    import time as _t
    from sqlalchemy.exc import IntegrityError, OperationalError

    def wrapper(*a, **k):
        for attempt in range(RETRIES):
            try:
                return fn(*a, **k)
            except (IntegrityError, ConcurrentUpdate, OperationalError) as e:
                if isinstance(e, OperationalError) and "locked" not in str(e).lower() and "deadlock" not in str(e).lower():
                    raise
                if attempt == RETRIES - 1:
                    raise
                _t.sleep(random.uniform(0.005, 0.03) * (2 ** attempt))
    wrapper.__name__ = fn.__name__
    wrapper.__doc__ = fn.__doc__
    return wrapper


class Store:
    def __init__(self, url: str):
        url = db_url(url)
        args = {"connect_args": {"check_same_thread": False, "timeout": 30}} if url.startswith("sqlite") else             {"pool_pre_ping": True, "pool_size": 2, "max_overflow": 3, "pool_recycle": 300,
             "connect_args": {"prepare_threshold": None}}     # pooled endpoints (PgBouncer) forbid prepared statements
        self.on_status = None              # optional callback(run_id, old, new, reason), e.g. notifications
        self.engine: Engine = create_engine(url, future=True, **args)
        if url.startswith("sqlite") and ":memory:" not in url:
            from sqlalchemy import event

            @event.listens_for(self.engine, "connect")
            def _sqlite_pragmas(dbapi_conn, _):      # readers never block the writer; waits are bounded
                cur = dbapi_conn.cursor()
                cur.execute("PRAGMA journal_mode=WAL")
                cur.execute("PRAGMA busy_timeout=30000")
                cur.close()
        md.create_all(self.engine)

    # ------------------------------------------------------------ raw sources
    def put_blob(self, sha: str, filename: str, data: bytes) -> None:
        with self.engine.begin() as c:
            if c.execute(select(blobs.c.sha256).where(blobs.c.sha256 == sha)).first() is None:
                c.execute(blobs.insert().values(sha256=sha, filename=filename[:300], size=len(data), data=data,
                                                created_at=now()))

    def get_blob(self, sha: str) -> tuple[str, bytes] | None:
        with self.engine.connect() as c:
            row = c.execute(select(blobs.c.filename, blobs.c.data).where(blobs.c.sha256 == sha)).first()
        return (row[0], bytes(row[1])) if row else None

    # ------------------------------------------------------------ e-mail (exactly-once processing by Message-ID)
    def mail_claim(self, message_id: str, channel: str, sender: str, subject: str, raw_sha256: str,
                   stale_after: float = 600) -> bool:
        """True if this caller now owns the message. A second delivery of the same message (provider retry, two
        pollers) gets False, unless an earlier attempt died mid-way more than `stale_after` seconds ago."""
        import time
        from sqlalchemy.exc import IntegrityError
        t = time.time()
        try:
            with self.engine.begin() as c:
                c.execute(mail_log.insert().values(message_id=message_id, received_at=now(), claimed_at=t, channel=channel,
                                                   sender=sender[:300], subject=subject[:2000], status="processing",
                                                   kind="", run_id="", detail="", raw_sha256=raw_sha256))
            return True
        except IntegrityError:
            with self.engine.begin() as c:
                return c.execute(update(mail_log).where(mail_log.c.message_id == message_id,
                                                        mail_log.c.status.in_(("processing", "error")),
                                                        mail_log.c.claimed_at < t - stale_after)
                                 .values(claimed_at=t, status="processing")).rowcount == 1

    def mail_update(self, message_id: str, **fields) -> None:
        with self.engine.begin() as c:
            c.execute(update(mail_log).where(mail_log.c.message_id == message_id).values(**fields))

    def mail_get(self, message_id: str) -> dict | None:
        with self.engine.connect() as c:
            row = c.execute(select(mail_log).where(mail_log.c.message_id == message_id)).mappings().first()
        return dict(row) if row else None

    def mail_list(self, limit: int = 200) -> list[dict]:
        with self.engine.connect() as c:
            return [dict(r) for r in c.execute(select(mail_log).order_by(mail_log.c.claimed_at.desc()).limit(limit)).mappings()]

    # ------------------------------------------------------------ leases (serverless: no in-process lock is shared)
    def try_lease(self, rid: str, owner: str, seconds: float) -> bool:
        import time
        from sqlalchemy.exc import IntegrityError
        t = time.time()
        try:
            with self.engine.begin() as c:
                c.execute(leases.insert().values(run_id=rid, owner=owner, until=t + seconds))
            return True
        except IntegrityError:                       # a lease row exists: take it over only if it has expired
            with self.engine.begin() as c:
                return c.execute(update(leases).where(leases.c.run_id == rid, leases.c.until < t)
                                 .values(owner=owner, until=t + seconds)).rowcount == 1

    def release_lease(self, rid: str, owner: str) -> None:
        with self.engine.begin() as c:
            c.execute(update(leases).where(leases.c.run_id == rid, leases.c.owner == owner).values(until=0))

    # ------------------------------------------------------------ runs
    def create_run(self, title: str, project_id: str, project_root: str, approval_mode: str) -> str:
        rid = "RUN-" + secrets.token_hex(3).upper()
        with self.engine.begin() as c:
            c.execute(runs.insert().values(id=rid, project_id=project_id, title=title, project_root=project_root,
                                           status="CREATED", approval_mode=approval_mode, waiting_for="",
                                           created_at=now(), updated_at=now()))
            c.execute(events.insert().values(run_id=rid, subject="run", from_state="", to_state="CREATED",
                                             actor="system", reason=f"run created: {title}", evidence={}, ts=now()))
        return rid

    def run(self, rid: str) -> dict[str, Any]:
        with self.engine.connect() as c:
            row = c.execute(select(runs).where(runs.c.id == rid)).mappings().first()
        if row is None:
            raise NotFound(f"run {rid} not found")
        return dict(row)

    def runs(self) -> list[dict[str, Any]]:
        with self.engine.connect() as c:
            return [dict(r) for r in c.execute(select(runs).order_by(runs.c.created_at.desc())).mappings()]

    def set_run_status(self, rid: str, status: str, actor: str = "system", reason: str = "",
                       waiting_for: str = "") -> None:
        cur = self.run(rid)
        with self.engine.begin() as c:
            c.execute(runs.update().where(runs.c.id == rid).values(status=status, waiting_for=waiting_for,
                                                                   updated_at=now()))
            if cur["status"] != status:
                c.execute(events.insert().values(run_id=rid, subject="run", from_state=cur["status"], to_state=status,
                                                 actor=actor, reason=reason, evidence={}, ts=now()))
        if cur["status"] != status and self.on_status:
            self.on_status(rid, cur["status"], status, reason)

    # ------------------------------------------------------------ artifacts
    @_retry
    def put(self, rid: str, kind: str, obj: BaseModel | dict) -> int:
        data = obj.model_dump(mode="json") if isinstance(obj, BaseModel) else obj
        with self.engine.begin() as c:
            v = c.execute(select(func.max(artifacts.c.version)).where(
                artifacts.c.run_id == rid, artifacts.c.kind == kind)).scalar() or 0
            c.execute(artifacts.insert().values(run_id=rid, kind=kind, version=v + 1, data=data, created_at=now()))
            c.execute(events.insert().values(run_id=rid, subject=f"{kind}@v{v + 1}", from_state="", to_state="STORED",
                                             actor="system", reason=f"{kind} version {v + 1} stored", evidence={},
                                             ts=now()))
        return v + 1

    def replace(self, rid: str, kind: str, version: int, obj: BaseModel) -> None:
        """Only for documents that have never left POA (e.g. a contract before its first dispatch)."""
        with self.engine.begin() as c:
            c.execute(artifacts.update().where(artifacts.c.run_id == rid, artifacts.c.kind == kind,
                                               artifacts.c.version == version).values(data=obj.model_dump(mode="json")))

    def put_dict(self, rid: str, kind: str, data: dict) -> int:
        return self.put(rid, kind, data)

    def next_version(self, rid: str, kind: str) -> int:
        with self.engine.connect() as c:
            return (c.execute(select(func.max(artifacts.c.version)).where(
                artifacts.c.run_id == rid, artifacts.c.kind == kind)).scalar() or 0) + 1

    def get(self, rid: str, kind: str, model: type[T], version: int | None = None) -> T | None:
        q = select(artifacts.c.data).where(artifacts.c.run_id == rid, artifacts.c.kind == kind)
        q = q.where(artifacts.c.version == version) if version else q.order_by(artifacts.c.version.desc())
        with self.engine.connect() as c:
            row = c.execute(q.limit(1)).first()
        return model.model_validate(row[0]) if row else None

    def get_all(self, rid: str, kind: str, model: type[T]) -> list[T]:
        with self.engine.connect() as c:
            rows = c.execute(select(artifacts.c.data).where(artifacts.c.run_id == rid, artifacts.c.kind == kind)
                             .order_by(artifacts.c.version)).all()
        return [model.model_validate(r[0]) for r in rows]

    # ------------------------------------------------------------ tasks
    def create_task(self, rid: str, key: str, plan_version: int, agent_id: str | None) -> str:
        tid = f"{rid}:{key}"
        with self.engine.begin() as c:
            c.execute(tasks.insert().values(id=tid, run_id=rid, key=key, plan_version=plan_version,
                                            state=TaskState.CREATED.value, contract_version=0, agent_id=agent_id,
                                            attempts=0, updated_at=now()))
            c.execute(events.insert().values(run_id=rid, subject=f"task:{key}", from_state="",
                                             to_state=TaskState.CREATED.value, actor="planner",
                                             reason="task created from plan", evidence={}, ts=now()))
        return tid

    def tasks(self, rid: str) -> list[dict[str, Any]]:
        with self.engine.connect() as c:
            return [dict(r) for r in c.execute(select(tasks).where(tasks.c.run_id == rid).order_by(tasks.c.key)).mappings()]

    def task(self, tid: str) -> dict[str, Any]:
        with self.engine.connect() as c:
            row = c.execute(select(tasks).where(tasks.c.id == tid)).mappings().first()
        if row is None:
            raise NotFound(f"task {tid} not found")
        return dict(row)

    @_retry
    def transition_task(self, tid: str, to: TaskState, actor: str, reason: str,
                        evidence: dict | None = None, **updates: Any) -> None:
        """The only way a task changes state: validated against the state machine, logged atomically. The update is a
        compare-and-swap on the state that was validated, so two workers can never both move the same task (the
        loser re-reads and is re-validated against the new state, which usually rejects it)."""
        with self.engine.begin() as c:
            row = c.execute(select(tasks).where(tasks.c.id == tid).with_for_update()).mappings().first()
            if row is None:
                raise NotFound(f"task {tid} not found")
            frm = TaskState(row["state"])
            check_transition(frm, to)
            done = c.execute(tasks.update().where(tasks.c.id == tid, tasks.c.state == frm.value)
                             .values(state=to.value, updated_at=now(), **updates)).rowcount
            if done != 1:
                raise ConcurrentUpdate(f"task {tid} changed while moving {frm.value} -> {to.value}")
            c.execute(events.insert().values(run_id=row["run_id"], subject=f"task:{row['key']}", from_state=frm.value,
                                             to_state=to.value, actor=actor, reason=reason, evidence=evidence or {},
                                             ts=now()))

    # ------------------------------------------------------------ events
    def events(self, rid: str) -> list[dict[str, Any]]:
        with self.engine.connect() as c:
            return [dict(r) for r in c.execute(select(events).where(events.c.run_id == rid).order_by(events.c.seq)).mappings()]

    def log_event(self, rid: str, subject: str, actor: str, reason: str, evidence: dict | None = None) -> None:
        with self.engine.begin() as c:
            c.execute(events.insert().values(run_id=rid, subject=subject, from_state="", to_state="", actor=actor,
                                             reason=reason, evidence=evidence or {}, ts=now()))

    # ------------------------------------------------------------ llm call log / cache (LLMService.CallLog)
    def cached_response(self, call_id: str) -> dict | None:
        with self.engine.connect() as c:
            row = c.execute(select(llm_calls.c.response).where(llm_calls.c.call_id == call_id,
                                                               llm_calls.c.status == "ok")
                            .order_by(llm_calls.c.id.desc()).limit(1)).first()
        return row[0] if row else None

    def record_call(self, req, resp, status: str, error: str = "") -> None:
        with self.engine.begin() as c:
            c.execute(llm_calls.insert().values(
                call_id=req.call_id, run_id=req.run_id, role=req.role, purpose=req.purpose,
                backend=resp.backend if resp else "", model=resp.model if resp else req.config.model, status=status,
                input_tokens=resp.input_tokens if resp else 0, output_tokens=resp.output_tokens if resp else 0,
                cost_usd=resp.cost_usd if resp else 0.0, latency_ms=resp.latency_ms if resp else 0,
                response=resp.data if (resp and status == "ok") else None, error=error, ts=now()))

    def llm_usage(self, rid: str) -> list[dict[str, Any]]:
        with self.engine.connect() as c:
            return [dict(r) for r in c.execute(select(llm_calls).where(llm_calls.c.run_id == rid)
                                               .order_by(llm_calls.c.id)).mappings()]


class KnowledgeStore:
    """Provenance-gated project knowledge (MP §15.1). Only authoritative provenance is ever retrieved as fact;
    a conflicting authoritative write is stored as CONFLICT instead of overwriting, unless it is USER_CONFIRMED
    (which supersedes)."""
    AUTHORITATIVE = ("USER_CONFIRMED", "CODE_VERIFIED", "TEST_VERIFIED", "EXECUTION_VERIFIED")

    def __init__(self, store: "Store"):
        self.engine = store.engine

    @_retry
    def write(self, project_id: str, kind: str, key: str, statement: str, provenance: str, source: str,
              data: dict | None = None) -> str:
        with self.engine.begin() as c:
            rows = c.execute(select(knowledge).where(knowledge.c.project_id == project_id, knowledge.c.kind == kind,
                                                     knowledge.c.key == key, knowledge.c.status == "ACTIVE")).mappings().all()
            current = rows[-1] if rows else None
            version = (max(r["version"] for r in rows) + 1) if rows else 1
            if current and current["statement"] == statement:
                return "UNCHANGED"
            auth_new = provenance in self.AUTHORITATIVE
            auth_cur = bool(current) and current["provenance"] in self.AUTHORITATIVE
            supersede = False
            if current is None:
                status = "ACTIVE"
            elif provenance == "USER_CONFIRMED":                       # the accountable human decides
                status, supersede = "ACTIVE", True
            elif auth_new and auth_cur:
                if current["provenance"] == "USER_CONFIRMED":
                    status = "CONFLICT"                                  # evidence contradicts a user decision
                else:
                    status, supersede = "ACTIVE", True                   # newer verified evidence wins
            elif auth_new:                                               # verified replaces an inference
                status, supersede = "ACTIVE", True
            elif auth_cur:
                status = "HYPOTHESIS"                                    # an inference never displaces a fact
            else:
                status, supersede = "ACTIVE", True
            if supersede:                                                # compare-and-swap: one writer wins
                if c.execute(knowledge.update().where(knowledge.c.id == current["id"], knowledge.c.status == "ACTIVE")
                             .values(status="SUPERSEDED")).rowcount != 1:
                    raise ConcurrentUpdate(f"knowledge {key} changed concurrently")
            c.execute(knowledge.insert().values(project_id=project_id, kind=kind, key=key, statement=statement,
                                                data=data or {}, provenance=provenance, source=source, version=version,
                                                status=status, created_at=now()))
            return status

    def list(self, project_id: str | None = None, kind: str | None = None) -> list[dict[str, Any]]:
        q = select(knowledge).order_by(knowledge.c.id.desc())
        if project_id:
            q = q.where(knowledge.c.project_id == project_id)
        if kind:
            q = q.where(knowledge.c.kind == kind)
        with self.engine.connect() as c:
            return [dict(r) for r in c.execute(q).mappings()]

    def relevant(self, project_id: str, text: str, limit: int = 12) -> list[dict[str, Any]]:
        """Authoritative, active knowledge ranked by word overlap with `text` (never INFERRED/HYPOTHESIS)."""
        import re as _re
        words = {w for w in _re.findall(r"[a-z0-9]{4,}", text.lower())}
        rows = [r for r in self.list(project_id) if r["status"] == "ACTIVE" and r["provenance"] in self.AUTHORITATIVE]
        scored = []
        for r in rows:
            overlap = len(words & set(_re.findall(r"[a-z0-9]{4,}", (r["key"] + " " + r["statement"]).lower())))
            if overlap:
                scored.append((overlap, r))
        return [r for _, r in sorted(scored, key=lambda x: -x[0])[:limit]]


def dumps(obj: Any) -> str:
    return json.dumps(obj, indent=1, ensure_ascii=False, default=str)
