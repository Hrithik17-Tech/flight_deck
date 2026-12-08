"""poa.msg/v1 messages out (through a durable outbox with retries) and context in (architecture, task pack)."""
from __future__ import annotations

import hashlib
import json
import logging
import uuid
from datetime import datetime, timezone

import httpx

from .config import Settings
from .store import Store

log = logging.getLogger("coding_agent.poa")


class Messenger:
    def __init__(self, settings: Settings, store: Store, http: httpx.Client | None = None):
        self.s = settings
        self.store = store
        self.http = http or httpx.Client(timeout=30)

    # ------------------------------------------------------------------ building
    def envelope(self, job: dict, type_: str, payload: dict, *, to: str = "poa", stage: str = "",
                 reply_to: str = "", key_parts: tuple = ()) -> dict:
        rid = job["request_id"]
        parts = (self.s.agent_id, rid, job.get("task_key") or "", type_, stage, *key_parts)
        return {
            "schema": "poa.msg/v1",
            "message_id": "MSG-" + uuid.uuid4().hex[:12],
            "request_id": rid,
            "tdrf_id": job.get("tdrf_id") or "",
            "task_key": job.get("task_key") or "",
            "from": self.s.agent_id,
            "to": to,
            "type": type_,
            "stage": stage,
            "seq": self.store.next_seq(rid),
            "idempotency_key": hashlib.sha256("|".join(map(str, parts)).encode()).hexdigest()[:40],
            "reply_to": reply_to,
            "sent_at": datetime.now(timezone.utc).isoformat(),
            "payload": payload,
        }

    # ------------------------------------------------------------------ sending
    def send(self, job: dict, type_: str, payload: dict, **kw) -> dict:
        """Queue a message to POA (and to the next agent for hand-offs addressed to it), then try to deliver now."""
        msg = self.envelope(job, type_, payload, **kw)
        if msg["to"] not in ("poa", "") and self.s.next_agent_url:
            self.store.outbox_add("next", msg)
        self.store.outbox_add("poa", msg)       # POA accepts copies of agent-to-agent messages as they are
        self.flush()
        return msg

    def status(self, job: dict, state: str, message: str, waiting_on: str = "", key: str = "") -> dict:
        p = {"state": state, "message": message[:1500]}
        if waiting_on:
            p["waiting_on"] = waiting_on
        return self.send(job, "status", p, key_parts=(state, key or message[:80]))

    def flush(self) -> int:
        sent = 0
        for item in self.store.outbox_due():
            url, token = ((self.s.poa_url + "/api/flow/messages", self.s.poa_token) if item["target"] == "poa"
                          else (self.s.next_agent_url, self.s.next_agent_token))
            if not url or not token:
                self.store.outbox_done(item["id"], False, f"no URL or token for {item['target']}", dead=True)
                continue
            try:
                r = self.http.post(url, json=item["body"], headers={"Authorization": f"Bearer {token}"})
            except httpx.HTTPError as e:
                self.store.outbox_done(item["id"], False, f"network: {type(e).__name__}")
                continue
            if r.status_code < 300:
                self.store.outbox_done(item["id"], True)
                sent += 1
            elif r.status_code in (408, 429) or r.status_code >= 500:
                self.store.outbox_done(item["id"], False, f"{r.status_code}")
            else:
                # 4xx is final: log the reason (never the token) and stop retrying
                log.warning("message %s refused by %s: %s %s", item["body"].get("message_id"), item["target"],
                            r.status_code, r.text[:300])
                self.store.outbox_done(item["id"], False, f"{r.status_code} {r.text[:500]}", dead=True)
        return sent

    # ------------------------------------------------------------------ context from POA
    def _get_text(self, path: str) -> str:
        if not self.s.poa_token:
            return ""
        try:
            r = self.http.get(self.s.poa_url + path, headers={"Authorization": f"Bearer {self.s.poa_token}"},
                              timeout=120)
        except httpx.HTTPError:
            return ""
        return r.text if r.status_code == 200 else ""

    def architecture(self, request_id: str) -> str:
        return self._get_text(f"/api/runs/{request_id}/handoff/architecture.md")

    def task_context(self, request_id: str, task_key: str) -> str:
        return self._get_text(f"/api/runs/{request_id}/handoff/context/{task_key}.md") if task_key else ""


def parse_message(body) -> dict:
    """Validate an incoming poa.msg/v1 message enough to act on it safely."""
    if isinstance(body, (bytes, str)):
        body = json.loads(body)
    if not isinstance(body, dict) or body.get("schema") != "poa.msg/v1":
        raise ValueError("not a poa.msg/v1 message")
    for k in ("request_id", "type", "from"):
        if not body.get(k):
            raise ValueError(f"missing {k}")
    if not isinstance(body.get("payload", {}), dict):
        raise ValueError("payload must be an object")
    body.setdefault("payload", {})
    return body
