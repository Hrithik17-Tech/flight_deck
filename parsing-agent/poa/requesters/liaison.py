"""Two-way conversation with a requester: the append-only message log, question sync and the webhook dispatcher.

sync(p, rid) is idempotent and cheap. POA calls it after every status change and orchestration step, and the API calls
it on every read: new open questions and status changes become outbound messages, and undelivered messages are POSTed
to the requester's callback URL (signed, short timeout, no redirects, at most 5 attempts). A failing webhook is logged
and never blocks the pipeline."""
from __future__ import annotations

import json
import threading
import time
import uuid

import httpx

from ..contracts.requester import Message, Question
from ..store.db import now
from .clients import sign
from .composer import open_questions, settings_of

MSG, DELIVERY = "rq_message", "rq_delivery"
TERMINAL = {"COMPLETED", "COMPLETED_WITH_ISSUES", "CANCELLED"}
MAX_ATTEMPTS = 5
TRANSPORT: httpx.BaseTransport | None = None       # tests inject a mock transport
_local = threading.local()


def messages(p, rid: str) -> list[Message]:
    return p.store.get_all(rid, MSG, Message)


def add_message(p, rid: str, direction: str, type_: str, body: dict, question_id: str = "") -> Message:
    n = p.store.next_version(rid, MSG)
    m = Message(id=f"M-{n:04d}", direction=direction, type=type_, question_id=question_id, body=body, created_at=now())
    p.store.put(rid, MSG, m)
    return m


def run_error(p, rid: str) -> dict | None:
    """The error that currently stops the run, with a hint a requester can act on; None when the run is fine.
    Serverless hosts store it as `run_error`; the worker logs it as a run event until the next status change."""
    if p.store.run(rid)["status"] in TERMINAL:          # a finished or cancelled request is not stuck
        return None
    msg = (p._latest_dict(rid, "run_error") or {}).get("message", "")
    if not msg:
        for e in reversed(p.store.events(rid)):
            if e["subject"] != "run":
                continue
            if e.get("to_state"):
                break                                  # a status change after the error: it is resolved
            if (e.get("reason") or "").startswith("error:"):
                msg = e["reason"][6:].strip()
                break
    if not msg:
        return None
    low = msg.lower()
    if "insufficient_quota" in low or "credit" in low or "quota" in low:
        hint = "The model provider account has no credits. The POA owner must add credits; then call /step again."
    elif "ratelimit" in low or "429" in low or "rate limit" in low:
        hint = "The model provider is rate-limiting POA. Wait a minute, then call /step again (back off between calls)."
    elif "timeout" in low or "connection" in low:
        hint = "POA could not reach the model provider. Call /step again in a minute."
    else:
        hint = "POA stopped on an internal error. The POA owner can see details in the dashboard; /step retries it."
    return {"message": msg[:500], "hint": hint}


def question_view(p, rid: str, base_url: str = "") -> list[Question]:
    """All questions ever asked, with their current status: open (still needed), answered, or closed."""
    msgs = messages(p, rid)
    open_now = {q.id: q for q in open_questions(p, rid, base_url)}
    answered = {m.question_id for m in msgs if m.direction == "inbound" and m.type == "answer" and m.body.get("accepted")}
    seen: dict[str, Question] = {}
    for m in msgs:
        if m.type == "question" and m.question_id not in seen:
            seen[m.question_id] = Question.model_validate({**m.body, "created_at": m.created_at})
    for qid, q in open_now.items():
        if qid in seen:                                # keep the first-asked time, refresh the context
            q.created_at = seen[qid].created_at
        seen[qid] = q
    for qid, q in seen.items():
        q.status = "open" if qid in open_now and qid not in answered else "answered" if qid in answered else "closed"
    return list(seen.values())


def sync(p, rid: str, base_url: str = "") -> None:
    if getattr(_local, "busy", False):                 # status changes inside an answer must not recurse
        return
    rq = settings_of(p, rid)
    if not rq:
        return
    _local.busy = True
    try:
        base = base_url or rq.get("base_url", "")
        msgs = messages(p, rid)
        asked = {m.question_id for m in msgs if m.type == "question"}
        for q in open_questions(p, rid, base):
            if q.id not in asked:
                add_message(p, rid, "outbound", "question", q.model_dump(mode="json"), q.id)
        err = run_error(p, rid)
        last_err = next((m.body.get("error") for m in reversed(msgs) if m.type == "notice" and "error" in m.body), None)
        if err and err["message"] != last_err:              # tell the requester once per distinct error
            add_message(p, rid, "outbound", "notice", {"error": err["message"], "hint": err["hint"]})
        elif not err and last_err:
            add_message(p, rid, "outbound", "notice", {"error": "", "hint": "resolved: the request is moving again"})
        status = p.store.run(rid)["status"]
        last = next((m.body.get("status") for m in reversed(msgs) if m.type == "status"), None)
        if status != last:
            add_message(p, rid, "outbound", "status", {
                "status": status, "terminal": status in TERMINAL,
                "open_questions": [q.id for q in question_view(p, rid, base) if q.status == "open"],
                "outputs_url": f"{base}/v1/requests/{rid}/outputs"})
        deliver_pending(p, rid, rq)
    finally:
        _local.busy = False


def _event_type(m: Message) -> str:
    if m.type == "question":
        return "question.created"
    if m.type == "status":
        return "request.completed" if m.body.get("terminal") else "request.status_changed"
    return f"{m.type}.created"


def deliver_pending(p, rid: str, rq: dict, limit: int = 10) -> int:
    url = rq.get("callback_url")
    if not url:
        return 0
    deliveries = _deliveries(p, rid)
    done = {d["message_id"] for d in deliveries if d.get("ok")}
    attempts: dict[str, int] = {}
    for d in deliveries:
        attempts[d["message_id"]] = attempts.get(d["message_id"], 0) + 1
    sent = 0
    for m in messages(p, rid):
        if m.direction != "outbound" or m.id in done or attempts.get(m.id, 0) >= MAX_ATTEMPTS:
            continue
        if sent >= limit:
            break
        event = {"event": _event_type(m), "delivery_id": uuid.uuid4().hex, "request_id": rid,
                 "external_ref": rq.get("external_ref"), "message": m.model_dump(mode="json")}
        body = json.dumps(event, ensure_ascii=False).encode("utf-8")
        ts = str(int(time.time()))
        rec = {"message_id": m.id, "event": event["event"], "attempt": attempts.get(m.id, 0) + 1, "at": now()}
        try:
            with httpx.Client(timeout=3.0, follow_redirects=False, transport=TRANSPORT) as c:
                r = c.post(url, content=body, headers={"Content-Type": "application/json", "X-POA-Event": event["event"],
                                                         "X-POA-Delivery": event["delivery_id"], "X-POA-Timestamp": ts,
                                                         "X-POA-Signature": sign(rq["client"], ts, body),
                                                         "User-Agent": "POA-Webhooks/1"})
            rec.update(status_code=r.status_code, ok=200 <= r.status_code < 300)
        except httpx.HTTPError as e:
            rec.update(status_code=0, ok=False, error=f"{type(e).__name__}: {str(e)[:200]}")
        p.store.put_dict(rid, DELIVERY, rec)
        sent += 1
    return sent


def _deliveries(p, rid: str) -> list[dict]:
    from sqlalchemy import select
    from ..store.db import artifacts
    with p.store.engine.connect() as c:
        return [dict(r[0]) for r in c.execute(select(artifacts.c.data).where(
            artifacts.c.run_id == rid, artifacts.c.kind == DELIVERY).order_by(artifacts.c.version))]
