"""Durable state: jobs queue with leases, dropped repeats, outgoing messages, per-request seq numbers.

Postgres in production (many workers claim with FOR UPDATE SKIP LOCKED); SQLite for development and tests.
One job per branch runs at a time (branch_locks), so two workers never push to the same branch.
"""
from __future__ import annotations

import json
import time
import uuid
from typing import Any

from sqlalchemy import (Column, Float, Integer, MetaData, String, Table, Text, and_, create_engine, delete, insert,
                        select, update)
from sqlalchemy.exc import IntegrityError

meta = MetaData()

jobs = Table(
    "coding_jobs", meta,
    Column("id", String(40), primary_key=True),
    Column("request_id", String(64), index=True),
    Column("tdrf_id", String(64)),
    Column("task_key", String(64), index=True),
    Column("repo", String(256)),
    Column("branch", String(256)),
    Column("base", String(256)),
    Column("kind", String(16)),            # implement | rework
    Column("status", String(16), index=True),  # queued running paused waiting done failed cancelled
    Column("control", String(16), default=""),  # pause | cancel, read by the worker between steps
    Column("payload", Text),
    Column("notes", Text, default="[]"),   # scope changes and answers to inject into the next step
    Column("attempts", Integer, default=0),
    Column("lease_owner", String(64)),
    Column("lease_until", Float, default=0.0),
    Column("budget_usd", Float),
    Column("spent_usd", Float, default=0.0),
    Column("question_id", String(64)),
    Column("source_message_id", String(64)),
    Column("result", Text),
    Column("error", Text),
    Column("created", Float),
    Column("updated", Float),
)
branch_locks = Table(
    "coding_branch_locks", meta,
    Column("branch_key", String(600), primary_key=True),
    Column("job_id", String(40)),
    Column("at", Float),
)
seen = Table("coding_seen", meta, Column("key", String(256), primary_key=True), Column("at", Float))
seqs = Table("coding_seqs", meta, Column("request_id", String(64), primary_key=True), Column("n", Integer))
outbox = Table(
    "coding_outbox", meta,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("target", String(16)),          # poa | next
    Column("body", Text),
    Column("status", String(16), index=True),  # pending sent dead
    Column("attempts", Integer, default=0),
    Column("next_at", Float, default=0.0),
    Column("last_error", Text),
)
events = Table(
    "coding_events", meta,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("job_id", String(40), index=True),
    Column("at", Float),
    Column("text", Text),
)

ACTIVE = ("queued", "running", "paused", "waiting")


def _row(r) -> dict[str, Any] | None:
    if r is None:
        return None
    d = dict(r._mapping)
    for k in ("payload", "notes", "result"):
        if k in d and isinstance(d[k], str):
            try:
                d[k] = json.loads(d[k])
            except json.JSONDecodeError:
                pass
    return d


class Store:
    def __init__(self, url: str):
        kw: dict[str, Any] = {"future": True, "pool_pre_ping": True}
        if url.startswith("sqlite"):
            kw["connect_args"] = {"check_same_thread": False, "timeout": 30}
        self.engine = create_engine(url, **kw)
        self.postgres = self.engine.dialect.name == "postgresql"
        meta.create_all(self.engine)

    # ------------------------------------------------------------------ dropped repeats
    def first_time(self, key: str) -> bool:
        """True the first time this idempotency key is seen; False on every repeat."""
        if not key:
            return True
        try:
            with self.engine.begin() as c:
                c.execute(insert(seen).values(key=key[:256], at=time.time()))
            return True
        except IntegrityError:
            return False

    # ------------------------------------------------------------------ seq numbers
    def next_seq(self, request_id: str) -> int:
        for _ in range(5):
            with self.engine.begin() as c:
                n = c.execute(update(seqs).where(seqs.c.request_id == request_id).values(n=seqs.c.n + 1)
                              .returning(seqs.c.n)).scalar()
                if n is not None:
                    return int(n)
            try:
                with self.engine.begin() as c:
                    c.execute(insert(seqs).values(request_id=request_id, n=1))
                return 1
            except IntegrityError:
                continue
        raise RuntimeError("could not allocate a seq number")

    # ------------------------------------------------------------------ jobs
    def enqueue(self, *, request_id: str, tdrf_id: str, task_key: str, repo: str, branch: str, base: str,
                kind: str, payload: dict, budget_usd: float, source_message_id: str = "") -> str:
        jid = "CJ-" + uuid.uuid4().hex[:10]
        now = time.time()
        with self.engine.begin() as c:
            c.execute(insert(jobs).values(
                id=jid, request_id=request_id, tdrf_id=tdrf_id, task_key=task_key, repo=repo, branch=branch,
                base=base, kind=kind, status="queued", control="", payload=json.dumps(payload), notes="[]",
                attempts=0, lease_until=0.0, budget_usd=budget_usd, spent_usd=0.0,
                source_message_id=source_message_id, created=now, updated=now))
        self.event(jid, f"queued ({kind}) for {repo}@{branch}")
        return jid

    def job(self, jid: str) -> dict | None:
        with self.engine.connect() as c:
            return _row(c.execute(select(jobs).where(jobs.c.id == jid)).first())

    def jobs_for(self, request_id: str, task_key: str = "", active_only: bool = False) -> list[dict]:
        q = select(jobs).where(jobs.c.request_id == request_id)
        if task_key:
            q = q.where(jobs.c.task_key == task_key)
        if active_only:
            q = q.where(jobs.c.status.in_(ACTIVE))
        with self.engine.connect() as c:
            return [_row(r) for r in c.execute(q.order_by(jobs.c.created))]

    def list_jobs(self, limit: int = 100) -> list[dict]:
        with self.engine.connect() as c:
            return [_row(r) for r in c.execute(select(jobs).order_by(jobs.c.created.desc()).limit(limit))]

    def set(self, jid: str, **values) -> None:
        for k in ("payload", "notes", "result"):
            if k in values and not isinstance(values[k], str):
                values[k] = json.dumps(values[k])
        values["updated"] = time.time()
        with self.engine.begin() as c:
            c.execute(update(jobs).where(jobs.c.id == jid).values(**values))

    def add_note(self, jid: str, note: str) -> None:
        j = self.job(jid)
        if j:
            self.set(jid, notes=[*(j.get("notes") or []), note])

    def take_notes(self, jid: str) -> list[str]:
        j = self.job(jid)
        notes = list((j or {}).get("notes") or [])
        if notes:
            self.set(jid, notes=[])
        return notes

    def claim(self, worker: str, lease_seconds: int) -> dict | None:
        """Lease the oldest queued job whose branch is free. Safe with many workers on many hosts."""
        now = time.time()
        with self.engine.connect() as c:
            q = select(jobs.c.id, jobs.c.repo, jobs.c.branch).where(jobs.c.status == "queued") \
                .order_by(jobs.c.created).limit(20)
            candidates = list(c.execute(q))
        for jid, repo, branch in candidates:
            try:
                with self.engine.begin() as c:
                    c.execute(insert(branch_locks).values(branch_key=f"{repo}@{branch}", job_id=jid, at=now))
                    sel = select(jobs.c.id).where(and_(jobs.c.id == jid, jobs.c.status == "queued"))
                    if self.postgres:
                        sel = sel.with_for_update(skip_locked=True)
                    if c.execute(sel).first() is None:
                        raise _Skip()
                    c.execute(update(jobs).where(jobs.c.id == jid).values(
                        status="running", lease_owner=worker, lease_until=now + lease_seconds,
                        attempts=jobs.c.attempts + 1, updated=now))
            except (IntegrityError, _Skip):
                continue
            self.event(jid, f"claimed by {worker}")
            return self.job(jid)
        return None

    def heartbeat(self, jid: str, worker: str, lease_seconds: int) -> bool:
        with self.engine.begin() as c:
            r = c.execute(update(jobs).where(and_(jobs.c.id == jid, jobs.c.lease_owner == worker,
                                                  jobs.c.status == "running"))
                          .values(lease_until=time.time() + lease_seconds, updated=time.time()))
            return r.rowcount == 1

    def release(self, jid: str) -> None:
        with self.engine.begin() as c:
            c.execute(delete(branch_locks).where(branch_locks.c.job_id == jid))

    def finish(self, jid: str, status: str, **values) -> None:
        self.set(jid, status=status, lease_owner=None, lease_until=0.0, **values)
        self.release(jid)

    def requeue_expired(self, max_attempts: int) -> list[tuple[str, str]]:
        """Jobs whose worker vanished go back to the queue (or fail after max_attempts). Returns (id, new status)."""
        now = time.time()
        out = []
        with self.engine.connect() as c:
            stale = list(c.execute(select(jobs.c.id, jobs.c.attempts).where(
                and_(jobs.c.status == "running", jobs.c.lease_until < now))))
        for jid, attempts in stale:
            new = "failed" if attempts >= max_attempts else "queued"
            with self.engine.begin() as c:
                r = c.execute(update(jobs).where(and_(jobs.c.id == jid, jobs.c.status == "running",
                                                      jobs.c.lease_until < now))
                              .values(status=new, lease_owner=None, updated=now,
                                      error="worker stopped responding" if new == "failed" else None))
                if r.rowcount:
                    c.execute(delete(branch_locks).where(branch_locks.c.job_id == jid))
                    out.append((jid, new))
            if (jid, new) in out:
                self.event(jid, f"lease expired -> {new}")
        return out

    # ------------------------------------------------------------------ events
    def event(self, jid: str, text: str) -> None:
        with self.engine.begin() as c:
            c.execute(insert(events).values(job_id=jid, at=time.time(), text=text[:4000]))

    def events_of(self, jid: str) -> list[dict]:
        with self.engine.connect() as c:
            return [dict(r._mapping) for r in c.execute(select(events).where(events.c.job_id == jid)
                                                        .order_by(events.c.id))]

    # ------------------------------------------------------------------ outbox
    def outbox_add(self, target: str, body: dict) -> int:
        with self.engine.begin() as c:
            r = c.execute(insert(outbox).values(target=target, body=json.dumps(body), status="pending",
                                                attempts=0, next_at=0.0))
            return int(r.inserted_primary_key[0])

    def outbox_due(self, limit: int = 50) -> list[dict]:
        with self.engine.connect() as c:
            rows = c.execute(select(outbox).where(and_(outbox.c.status == "pending", outbox.c.next_at <= time.time()))
                             .order_by(outbox.c.id).limit(limit))
            return [{**dict(r._mapping), "body": json.loads(r.body)} for r in rows]

    def outbox_done(self, oid: int, ok: bool, error: str = "", dead: bool = False) -> None:
        with self.engine.begin() as c:
            if ok:
                c.execute(update(outbox).where(outbox.c.id == oid).values(status="sent"))
                return
            row = c.execute(select(outbox.c.attempts).where(outbox.c.id == oid)).first()
            n = (row[0] if row else 0) + 1
            delays = [30, 120, 600, 1800, 3600]
            c.execute(update(outbox).where(outbox.c.id == oid).values(
                attempts=n, last_error=error[:2000],
                status="dead" if dead or n > len(delays) else "pending",
                next_at=time.time() + delays[min(n - 1, len(delays) - 1)]))


class _Skip(Exception):
    pass
