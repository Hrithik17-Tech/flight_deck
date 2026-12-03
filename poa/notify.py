"""Outbound notifications when POA needs a human or a run finishes (MP §14: report results and required decisions).

Configure with environment variables:
  POA_NOTIFY_WEBHOOK   URL to POST to (Slack / Microsoft Teams incoming webhook, or any HTTP endpoint)
  POA_NOTIFY_FORMAT    "text" (default: {"text": ...}, accepted by Slack and Teams) or "json" (structured event)
  POA_PUBLIC_URL       base URL of the dashboard used in links (default http://127.0.0.1:8765)

Sending happens on a background thread; a failing webhook is recorded as a run event and never blocks POA.
"""
from __future__ import annotations

import os
import threading
from datetime import datetime, timezone

import httpx

NOTIFY_STATUSES = {
    "INTAKE_REVIEW": "could not verify the parsing of a source document and needs a check",
    "AWAITING_CLARIFICATION": "needs answers to clarification questions",
    "AWAITING_PLAN_APPROVAL": "needs plan approval",
    "PLAN_INVALID": "plan failed validation and needs a decision",
    "NEEDS_ATTENTION": "has blocked tasks that need a decision",
    "COMPLETED": "completed: every task independently verified",
    "COMPLETED_WITH_ISSUES": "finished with cancelled or unverified tasks",
    "CANCELLED": "was cancelled",
}


class Notifier:
    def __init__(self, store, url: str, fmt: str = "text", public_url: str = "http://127.0.0.1:8765",
                 timeout: float = 10.0):
        self.store, self.url, self.fmt, self.public_url, self.timeout = store, url, fmt, public_url.rstrip("/"), timeout

    @classmethod
    def from_env(cls, store) -> "Notifier | None":
        url = os.environ.get("POA_NOTIFY_WEBHOOK", "")
        if not url:
            return None
        return cls(store, url, os.environ.get("POA_NOTIFY_FORMAT", "text"),
                   os.environ.get("POA_PUBLIC_URL", "http://127.0.0.1:8765"))

    def payload(self, run: dict, old: str, new: str, reason: str) -> dict:
        link = f"{self.public_url}/#/runs/{run['id']}"
        what = NOTIFY_STATUSES[new]
        if self.fmt == "json":
            from .integrations.correlation import Correlation
            return {"event": "poa.run.status", "correlation": Correlation(run["id"]).with_key("status", new).as_dict(),
                    "run_id": run["id"], "title": run["title"], "project": run["project_id"],
                    "from": old, "to": new, "summary": what, "reason": reason, "url": link,
                    "at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
        return {"text": f"[POA] {run['title']} ({run['id']}) {what}. {reason[:300]}\n{link}"}

    def __call__(self, rid: str, old: str, new: str, reason: str) -> None:
        if new not in NOTIFY_STATUSES or old == new:
            return
        run = self.store.run(rid)
        body = self.payload(run, old, new, reason)
        threading.Thread(target=self._send, args=(rid, body), daemon=True, name="poa-notify").start()

    def _send(self, rid: str, body: dict) -> None:
        try:
            from .integrations.correlation import Correlation
            r = httpx.post(self.url, json=body, timeout=self.timeout,
                           headers=Correlation(rid).with_key("notify", body.get("to", ""), body.get("text", "")).headers())
            if r.status_code >= 400:
                raise httpx.HTTPStatusError(f"webhook returned {r.status_code}", request=r.request, response=r)
        except Exception as e:  # never let a notification failure affect the run
            try:
                self.store.log_event(rid, "notification", "system", f"notification failed: {str(e)[:300]}")
            except Exception:
                pass
