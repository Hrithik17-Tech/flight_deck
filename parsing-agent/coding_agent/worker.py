"""Workers: claim jobs and code. Run as many as you like, on as many hosts as you like (they share the database).

    python -m coding_agent worker --concurrency 4
"""
from __future__ import annotations

import logging
import os
import signal
import socket
import threading
import time

from .agent import CodingAgent
from .config import Settings
from .poa_client import Messenger
from .store import Store

log = logging.getLogger("coding_agent.worker")


class Worker:
    def __init__(self, settings: Settings, store: Store | None = None, messenger: Messenger | None = None,
                 agent_factory=None, name: str = ""):
        self.s = settings
        self.store = store or Store(settings.database_url)
        self.m = messenger or Messenger(settings, self.store)
        self.name = name or f"{socket.gethostname()}-{os.getpid()}"
        self.agent_factory = agent_factory or (lambda wid: CodingAgent(self.s, self.store, self.m, worker_id=wid))
        self.stopping = threading.Event()

    def housekeeping(self) -> None:
        for jid, status in self.store.requeue_expired(self.s.max_attempts):
            if status == "failed":
                j = self.store.job(jid)
                self.m.send(j, "error", {"code": "coding_failed",
                                         "message": "The coding worker stopped responding several times."},
                            key_parts=("lease", jid))
        self.m.flush()

    def run_once(self, wid: str | None = None) -> str | None:
        """Claim and run one job. Returns its final status, or None when the queue is empty."""
        wid = wid or self.name
        job = self.store.claim(wid, self.s.lease_seconds)
        if not job:
            return None
        return self.agent_factory(wid).process(job)

    def _loop(self, wid: str) -> None:
        while not self.stopping.is_set():
            try:
                self.housekeeping()
                if self.run_once(wid) is None:
                    self.stopping.wait(3)
            except Exception:  # noqa: BLE001 - one bad job must not kill the worker
                log.exception("worker %s loop error", wid)
                self.stopping.wait(10)

    def run_forever(self, concurrency: int = 1) -> None:
        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                signal.signal(sig, lambda *_: self.stopping.set())
            except ValueError:
                pass
        threads = [threading.Thread(target=self._loop, args=(f"{self.name}-{i}",), daemon=True)
                   for i in range(concurrency)]
        for t in threads:
            t.start()
        log.info("%s: %d worker thread(s) running", self.name, concurrency)
        while not self.stopping.is_set():
            time.sleep(1)
        # running jobs keep their lease until it expires; another worker picks them up
        for t in threads:
            t.join(timeout=5)
