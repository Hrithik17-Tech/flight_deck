"""One place that runs every connected integration for a run (Jira, Flight Control) and delivers results (C6).

`sync(rid)` is idempotent: each integration compares what POA wants with what it last delivered and sends only the
difference, so it is called after every orchestration step (worker and serverless /step alike) and on demand.
A failing integration never stops the run: the error is recorded on the run once and retried by the next sync.
"""
from __future__ import annotations

import logging
import os
import threading
import time

from . import correlation as c1

log = logging.getLogger("poa.integrations")
MIN_INTERVAL = 5.0


class Integrations:
    def __init__(self, p):
        self.p = p
        self._jira = None
        self._jira_loaded = False
        self._fc = None
        self._bridge = None
        self._last: dict[str, float] = {}
        self._errors: dict[str, str] = {}
        self._lock = threading.Lock()

    # ------------------------------------------------------------------ components (replaceable in tests)
    @property
    def jira(self):
        if not self._jira_loaded:
            from .jira import JiraSync, client_from_env
            client = client_from_env()
            self._jira = JiraSync(self.p, client) if client else None
            self._jira_loaded = True
        return self._jira

    def use_jira(self, client) -> None:
        from .jira import JiraSync
        self._jira, self._jira_loaded = (JiraSync(self.p, client) if client else None), True

    @property
    def flight_control(self):
        if self._fc is None:
            from .flight_control import FlightControl
            self._fc = FlightControl(self.p)
        return self._fc

    def use_flight_control(self, send=None, task_callback=None) -> None:
        from .flight_control import FlightControl
        self._fc = FlightControl(self.p, send=send, task_callback=task_callback)

    @property
    def bridge(self):
        if self._bridge is None:
            from .scm import PullRequestBridge
            self._bridge = PullRequestBridge(self.p)
        return self._bridge

    def use_bridge(self, diff_fetcher=None) -> None:
        from .scm import PullRequestBridge
        self._bridge = PullRequestBridge(self.p, diff_fetcher=diff_fetcher)

    # ------------------------------------------------------------------ results (C6)
    def deliver_result(self, rid: str, key: str, result, via: str) -> None:
        """Park an agent result where collect() picks it up (the store works on every host, disk or not)."""
        self.p.store.put(rid, f"inbox:{key}", {"result": result.model_dump(mode="json")})
        pr = f"; pull request {result.pull_request.url}" if result.pull_request else ""
        self.p.store.log_event(rid, f"task:{key}", via, f"result received ({result.status.value}){pr}",
                               {"correlation": c1.for_task(self.p, rid, key).as_dict()})
        log.info("result for %s received from %s (%s)", key, via, result.status.value)

    # ------------------------------------------------------------------ sync
    def configured(self) -> dict:
        return {"jira": self.jira is not None,
                "flight_control": bool(os.environ.get("POA_FLIGHT_CONTROL_URL")) or self._fc is not None,
                "scm_bridge": True,
                "codecommit_region": os.environ.get("POA_CODECOMMIT_REGION") or os.environ.get("AWS_REGION") or ""}

    def sync(self, rid: str, force: bool = False, pull: bool = False) -> dict:
        now = time.monotonic()
        with self._lock:
            if not force and now - self._last.get(rid, 0.0) < MIN_INTERVAL:
                return {"skipped": "synced moments ago"}
            self._last[rid] = now
        out: dict = {}
        with c1.bound(c1.Correlation(rid)):
            for name, fn in (("jira", self._jira_sync(rid, pull)), ("flight_control", self._fc_sync(rid))):
                if fn is None:
                    continue
                try:
                    out[name] = fn()
                    self._errors.pop(f"{rid}:{name}", None)
                except Exception as e:  # recorded once per distinct error, retried next sync
                    msg = f"{type(e).__name__}: {str(e)[:300]}"
                    out[name] = {"error": msg}
                    if self._errors.get(f"{rid}:{name}") != msg:
                        self._errors[f"{rid}:{name}"] = msg
                        try:
                            self.p.store.log_event(rid, "integration", name, f"sync failed (will retry): {msg}")
                        except Exception:
                            pass
                    log.warning("%s sync failed: %s", name, msg)
        return out

    def _jira_sync(self, rid: str, pull: bool):
        j = self.jira
        if j is None:
            return None
        return lambda: {**j.push(rid), **({"pulled": j.pull(rid)} if pull else {})}

    def _fc_sync(self, rid: str):
        fc = self.flight_control
        if fc.send is None and not fc.ledger(rid)["tokens"]:
            return None
        return lambda: fc.push(rid)
