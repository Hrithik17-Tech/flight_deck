"""C1: the request id and correlation header every POA message carries.

Every outbound HTTP call (agent dispatch, notifications, Jira, Flight Control), every API response and every log line
names the request it belongs to, so one request can be followed across the agents:

  X-POA-Request-Id   the run id (RUN-xxxxxx): one requirement request, end to end
  X-POA-Task-Key     the task (T-01) when the message is about one task
  X-POA-Ticket-Key   the Jira issue key when the task has one
  X-POA-Contract     the version of this contract (poa.c1/v1)
  Idempotency-Key    stable for the same logical message, so a receiver can drop a retried duplicate

Bodies that are JSON carry the same values under "correlation".
"""
from __future__ import annotations

import contextvars
import hashlib
import logging
import re
from contextlib import contextmanager
from dataclasses import asdict, dataclass, replace

CONTRACT = "poa.c1/v1"
H_REQUEST, H_TASK, H_TICKET, H_CONTRACT, H_IDEMPOTENCY = (
    "X-POA-Request-Id", "X-POA-Task-Key", "X-POA-Ticket-Key", "X-POA-Contract", "Idempotency-Key")
RUN_ID = re.compile(r"\bRUN-[0-9A-F]{6}\b")
TASK_IN_PATH = re.compile(r"/(?:tasks|context)/(T-\d{1,4})\b")


@dataclass(frozen=True)
class Correlation:
    request_id: str = ""
    task_key: str = ""
    ticket_key: str = ""
    idempotency_key: str = ""

    def headers(self) -> dict[str, str]:
        h = {H_CONTRACT: CONTRACT}
        for name, value in ((H_REQUEST, self.request_id), (H_TASK, self.task_key), (H_TICKET, self.ticket_key),
                            (H_IDEMPOTENCY, self.idempotency_key)):
            if value:
                h[name] = value
        return h

    def as_dict(self) -> dict:
        return {**asdict(self), "contract": CONTRACT}

    def with_key(self, *parts: object) -> "Correlation":
        """A copy whose idempotency key is derived from this message's identity (same parts -> same key)."""
        return replace(self, idempotency_key=idempotency_key(self.request_id, self.task_key, *parts))

    @classmethod
    def from_headers(cls, headers) -> "Correlation":
        get = headers.get
        return cls(request_id=(get(H_REQUEST) or get(H_REQUEST.lower()) or "")[:40],
                   task_key=(get(H_TASK) or get(H_TASK.lower()) or "")[:20],
                   ticket_key=(get(H_TICKET) or get(H_TICKET.lower()) or "")[:40],
                   idempotency_key=(get(H_IDEMPOTENCY) or get(H_IDEMPOTENCY.lower()) or "")[:100])


def idempotency_key(*parts: object) -> str:
    return hashlib.sha256("\x1f".join(str(p) for p in parts).encode()).hexdigest()[:32]


_current: contextvars.ContextVar[Correlation] = contextvars.ContextVar("poa_correlation", default=Correlation())


def current() -> Correlation:
    return _current.get()


@contextmanager
def bound(c: Correlation):
    token = _current.set(c)
    try:
        yield c
    finally:
        _current.reset(token)


def bind(c: Correlation):
    """Set the correlation for the rest of this context (an HTTP request, a worker job)."""
    return _current.set(c)


def for_task(p, rid: str, key: str = "") -> Correlation:
    """The correlation of a run or one of its tasks, with the Jira key when the task has a ticket."""
    ticket = ""
    if key:
        try:
            ticket = ((p._latest_dict(rid, f"jira:{key}") or {}).get("issue_key") or "")
        except Exception:
            ticket = ""
    return Correlation(request_id=rid, task_key=key, ticket_key=ticket)


def from_path(path: str, headers) -> Correlation:
    """Correlation of an incoming request: its headers, filled in from the URL (/api/runs/RUN-x/tasks/T-01/...)."""
    c = Correlation.from_headers(headers)
    if not c.request_id:
        m = RUN_ID.search(path)
        c = replace(c, request_id=m.group(0) if m else "")
    if not c.task_key:
        m = TASK_IN_PATH.search(path)
        c = replace(c, task_key=m.group(1) if m else "")
    return c


class CorrelationFilter(logging.Filter):
    """Adds request_id / task_key to every log record, so `%(request_id)s` works in any log format."""

    def filter(self, record: logging.LogRecord) -> bool:
        c = _current.get()
        record.request_id = c.request_id or "-"
        record.task_key = c.task_key or "-"
        record.ticket_key = c.ticket_key or "-"
        return True


def configure_logging(level: int = logging.INFO) -> logging.Logger:
    """The `poa` logger: one line per event, always with the request id. Idempotent."""
    log = logging.getLogger("poa")
    if not any(isinstance(f, CorrelationFilter) for f in log.filters):
        log.addFilter(CorrelationFilter())
        h = logging.StreamHandler()
        h.addFilter(CorrelationFilter())
        h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s [%(request_id)s %(task_key)s] %(message)s"))
        log.addHandler(h)
        log.setLevel(level)
        log.propagate = False
    return log
