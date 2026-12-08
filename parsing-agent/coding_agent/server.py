"""Inbound endpoint POA (and the Git and testing agents, through POA) send messages to.

Answers within milliseconds: it only records the work and returns 2xx. Workers do the coding.
"""
from __future__ import annotations

import hmac
import logging
import re

from fastapi import FastAPI, Header, HTTPException, Request

from .config import Settings
from .poa_client import Messenger, parse_message
from .store import ACTIVE, Store

log = logging.getLogger("coding_agent.server")


class Inbox:
    """What to do with each message. Kept apart from FastAPI so workers and tests can call it directly."""

    def __init__(self, settings: Settings, store: Store, messenger: Messenger):
        self.s, self.store, self.m = settings, store, messenger

    def handle(self, msg: dict) -> dict:
        if not self.store.first_time(msg.get("idempotency_key") or msg.get("message_id") or ""):
            return {"accepted": True, "duplicate": True}
        t, stage, p = msg["type"], (msg.get("stage") or "").upper(), msg.get("payload") or {}
        if t == "handoff" and stage == "BRANCHED":
            return self._start(msg, "implement")
        if t == "handoff" and stage == "REWORK":
            return self._start(msg, "rework")
        if t == "command":
            return self._command(msg, (p.get("action") or "").lower())
        if t == "answer":
            return self._answer(msg)
        return {"accepted": True, "ignored": f"{t} {stage}".strip()}

    # ------------------------------------------------------------------ new work
    def _start(self, msg: dict, kind: str) -> dict:
        p = msg["payload"]
        prev = self.store.jobs_for(msg["request_id"], msg.get("task_key") or "")
        last = prev[-1] if prev else {}
        repo = p.get("repo") or last.get("repo")
        branch = p.get("branch") or last.get("branch")
        if not repo or not branch:
            self.m.send(self._job_like(msg), "error", {"code": "bad_handoff",
                        "message": f"{kind} hand-off without repo and branch; cannot start"},
                        key_parts=("bad_handoff", msg.get("message_id", "")))
            return {"accepted": True, "error": "repo and branch are required"}
        for j in self.store.jobs_for(msg["request_id"], msg.get("task_key") or "", active_only=True):
            if j["branch"] == branch:
                # a new hand-off for the same branch replaces older unfinished work
                self.store.set(j["id"], control="cancel")
                if j["status"] != "running":
                    self.store.finish(j["id"], "cancelled")
        payload = dict(p)
        if kind == "rework":
            payload = {**(last.get("payload") or {}), "rework": p}
        jid = self.store.enqueue(
            request_id=msg["request_id"], tdrf_id=msg.get("tdrf_id") or "", task_key=msg.get("task_key") or "",
            repo=repo, branch=branch, base=p.get("base") or last.get("base") or "main", kind=kind, payload=payload,
            budget_usd=self.s.budget_usd, source_message_id=msg.get("message_id", ""))
        return {"accepted": True, "job_id": jid}

    # ------------------------------------------------------------------ commands
    def _targets(self, msg: dict, statuses=ACTIVE) -> list[dict]:
        return [j for j in self.store.jobs_for(msg["request_id"], msg.get("task_key") or "")
                if j["status"] in statuses]

    def _command(self, msg: dict, action: str) -> dict:
        p = msg["payload"]
        reason = p.get("reason") or ""
        if action == "status":
            jobs = self.store.jobs_for(msg["request_id"], msg.get("task_key") or "")
            job = jobs[-1] if jobs else self._job_like(msg)
            state = {"queued": "working", "running": "working", "waiting": "waiting", "paused": "paused",
                     "done": "done", "failed": "failed", "cancelled": "cancelled"}.get(job.get("status"), "idle")
            text = (f"{job.get('status', 'no job')}: {job['repo']}@{job['branch']}, ${job.get('spent_usd') or 0:.2f} "
                    f"of ${job.get('budget_usd') or self.s.budget_usd:.2f} spent" if jobs
                    else "No coding work for this request yet.")
            if jobs and job.get("error"):
                text += f". Last error: {job['error'][:300]}"
            self.m.status(job, state, text, waiting_on="person" if state == "waiting" else "",
                          key=msg.get("message_id", ""))
            return {"accepted": True}
        if action == "cancel":
            for j in self._targets(msg):
                self.store.set(j["id"], control="cancel")
                if j["status"] != "running":
                    self.store.finish(j["id"], "cancelled")
            return {"accepted": True}
        if action == "pause":
            for j in self._targets(msg, ("queued", "running")):
                if j["status"] == "running":
                    self.store.set(j["id"], control="pause")
                else:
                    self.store.set(j["id"], status="paused")
                    self.m.status(j, "paused", "Paused before it started.", key=msg.get("message_id", ""))
            return {"accepted": True}
        if action in ("resume", "retry"):
            statuses = ("paused", "waiting") if action == "resume" else ("failed", "paused", "waiting")
            n = 0
            for j in self._targets(msg, statuses):
                self.store.set(j["id"], status="queued", control="", error=None, attempts=0)
                if reason:
                    self.store.add_note(j["id"], f"{action}: {reason}")
                n += 1
            return {"accepted": True, "requeued": n}
        if action == "change":
            jobs = self._targets(msg)
            for j in jobs:
                self.store.add_note(j["id"], f"Scope change from POA: {reason}")
            job = jobs[-1] if jobs else self._job_like(msg)
            self.m.status(job, "working" if jobs else "idle",
                          f"Scope change noted: {reason[:500]}. "
                          + ("It will be applied at the next step of the running work." if jobs
                             else "No coding work is running for this request; it will apply to the next hand-off."),
                          key=msg.get("message_id", ""))
            return {"accepted": True}
        return {"accepted": True, "ignored": f"command {action}"}

    # ------------------------------------------------------------------ answers from people
    def _answer(self, msg: dict) -> dict:
        p = msg["payload"]
        answer = str(p.get("answer") or p.get("choice") or p.get("text") or p)
        for j in self._targets(msg, ("waiting",)):
            if msg.get("reply_to") and j.get("question_id") and msg["reply_to"] != j["question_id"]:
                continue
            result = dict(j.get("result") or {})
            asked = (result.get("asked") or [{}])[-1].get("question", "") if result.get("asked") else ""
            result.setdefault("answers", []).append({"question": asked, "answer": answer})
            if re.search(r"\b(stop|developer takes over|accept: nothing)\b", answer, re.I):
                self.store.finish(j["id"], "cancelled", result=result)
                self.store.event(j["id"], f"stopped by answer: {answer[:200]}")
                continue
            budget = j["budget_usd"]
            m = re.search(r"add \$?(\d+(?:\.\d+)?)", answer, re.I)
            if m or (j["spent_usd"] or 0) >= budget:
                budget = (j["spent_usd"] or 0) + (float(m.group(1)) if m else self.s.budget_usd)
            self.store.set(j["id"], status="queued", control="", question_id=None, result=result,
                           budget_usd=budget, attempts=0)
            self.store.event(j["id"], f"answer received; requeued (budget ${budget:.2f})")
        return {"accepted": True}

    @staticmethod
    def _job_like(msg: dict) -> dict:
        return {"id": "", "request_id": msg["request_id"], "tdrf_id": msg.get("tdrf_id") or "",
                "task_key": msg.get("task_key") or "", "repo": "", "branch": ""}


def create_app(settings: Settings | None = None, store: Store | None = None,
               messenger: Messenger | None = None) -> FastAPI:
    s = settings or Settings.from_env()
    st = store or Store(s.database_url)
    m = messenger or Messenger(s, st)
    inbox = Inbox(s, st, m)
    app = FastAPI(title="Delulu coding agent")
    app.state.inbox = inbox

    def auth(authorization: str | None):
        if not s.inbound_token:
            raise HTTPException(503, "CODING_INBOUND_TOKEN is not set")
        given = (authorization or "").removeprefix("Bearer ").strip()
        if not hmac.compare_digest(given.encode(), s.inbound_token.encode()):
            raise HTTPException(401, "bad token")

    @app.get("/health")
    def health():
        return {"ok": True, "agent": s.agent_id}

    @app.post("/messages")
    async def messages(request: Request, authorization: str | None = Header(None)):
        auth(authorization)
        try:
            msg = parse_message(await request.body())
        except ValueError as e:
            raise HTTPException(422, str(e)) from None
        if msg.get("to") not in (s.agent_id, "", None):
            return {"accepted": True, "ignored": "not addressed to the coding agent"}
        return inbox.handle(msg)

    @app.get("/jobs")
    def jobs(authorization: str | None = Header(None), limit: int = 50):
        auth(authorization)
        return [{k: j[k] for k in ("id", "request_id", "task_key", "repo", "branch", "kind", "status", "spent_usd",
                                   "budget_usd", "error", "created", "updated")} for j in st.list_jobs(limit)]

    @app.get("/jobs/{jid}")
    def job(jid: str, authorization: str | None = Header(None)):
        auth(authorization)
        j = st.job(jid)
        if not j:
            raise HTTPException(404, "no such job")
        return {**j, "events": st.events_of(jid)}

    return app
