"""Sub-agent hub: every POA sub-agent as a shared service that ANY agent can call.

Callers: POA's own pipeline, the design agent, the requester liaison, and other teams' executor agents (remote, over
REST `POST /api/hub/{id}` or MCP `POST /mcp`, tools/list + tools/call). Everyone gets the same sub-agents, the same
limits and the same statistics.

Concurrency model (many callers at once):
* Each sub-agent has `max_concurrency` slots. Requests beyond that wait in a priority queue (higher `priority` first,
  FIFO within a priority) with aging: every second of waiting adds priority, so low-priority work cannot starve.
* Waiting is bounded (`wait_timeout`): a saturated sub-agent answers "busy" (HTTP 429) instead of hanging.
* Single-flight idempotency: concurrent calls with the same `idempotency_key` run once; later ones get the result.
* The work runs in the CALLER's thread, not in a shared pool, so a pool can never starve itself.

Deadlock rules:
* A call made from inside a sub-agent (nested) does not queue: it runs inline. Queues are only entered by top-level
  calls, so no cycle of "A waits for a slot held by B which waits for A" can form.
* Sub-agents never take run locks. Callers must not hold a run lock while invoking a sub-agent that touches that run
  (the hub records the run id in its stats so violations are visible).
* All waits have timeouts; nothing in the hub blocks forever.

Across serverless instances the slot counts are per instance (each instance protects its own model quota); run state
itself is protected by database leases and compare-and-swap writes, not by the hub.
"""
from __future__ import annotations

import base64
import itertools
import threading
import time
from collections import Counter
from dataclasses import dataclass, field
from typing import Any, Callable

from pydantic import BaseModel, ConfigDict, Field, ValidationError

AGING_PER_SECOND = 2.0
DEFAULT_WAIT = 30.0
IDEMPOTENCY_TTL = 600.0


class HubError(Exception):
    status = 400


class HubBusy(HubError):
    status = 429


class HubNotFound(HubError):
    status = 404


class In(BaseModel):
    model_config = ConfigDict(extra="forbid")


@dataclass
class SubAgent:
    id: str
    name: str
    layer: str                    # intake | analysis | delivery | requester | utility
    kind: str                     # deterministic | model
    does: str
    input: type[BaseModel]
    fn: Callable[["Hub", Any, str], Any]
    max_concurrency: int = 8
    checked_by: str = ""


@dataclass
class _State:
    cv: threading.Condition = field(default_factory=threading.Condition)
    running: int = 0
    waiting: list = field(default_factory=list)        # [priority, enqueued_at, seq]
    calls: int = 0
    ok: int = 0
    errors: int = 0
    busy: int = 0
    nested: int = 0
    deduplicated: int = 0
    peak_running: int = 0
    peak_waiting: int = 0
    total_ms: float = 0.0
    max_ms: float = 0.0
    total_wait_ms: float = 0.0
    callers: Counter = field(default_factory=Counter)
    last_error: str = ""


_tls = threading.local()


class Hub:
    def __init__(self, pipeline):
        self.p = pipeline
        self.agents: dict[str, SubAgent] = {}
        self._state: dict[str, _State] = {}
        self._seq = itertools.count()
        self._idem_lock = threading.Lock()
        self._idem: dict[str, tuple[float, Any]] = {}
        self._inflight: dict[str, threading.Event] = {}
        self._cache_lock = threading.Lock()
        self._cache: dict[str, Any] = {}               # e.g. project indexes, built once per snapshot
        from .skills.registry import register_all
        register_all(self)

    # ------------------------------------------------------------------ registry
    def register(self, agent: SubAgent) -> None:
        self.agents[agent.id] = agent
        self._state.setdefault(agent.id, _State())

    # ------------------------------------------------------------------ scheduling
    def _acquire(self, sid: str, priority: float, timeout: float) -> float:
        spec, st = self.agents[sid], self._state[sid]
        me = [priority, time.monotonic(), next(self._seq)]
        with st.cv:
            st.waiting.append(me)
            st.peak_waiting = max(st.peak_waiting, len(st.waiting))
            deadline = me[1] + timeout
            while True:
                now = time.monotonic()
                if st.running < spec.max_concurrency:
                    best = max(st.waiting, key=lambda w: (w[0] + (now - w[1]) * AGING_PER_SECOND, -w[2]))
                    if best is me:
                        break
                left = deadline - now
                if left <= 0:
                    st.waiting.remove(me)
                    st.busy += 1
                    st.cv.notify_all()
                    raise HubBusy(f"{sid} is busy ({st.running} running, {len(st.waiting)} waiting); retry later")
                st.cv.wait(min(left, 0.5))                      # re-evaluate aging regularly
            st.waiting.remove(me)
            st.running += 1
            st.peak_running = max(st.peak_running, st.running)
            st.cv.notify_all()
        return (time.monotonic() - me[1]) * 1000

    def _release(self, sid: str) -> None:
        st = self._state[sid]
        with st.cv:
            st.running -= 1
            st.cv.notify_all()

    def run(self, sid: str, fn: Callable[[], Any], caller: str = "poa", priority: float = 50,
            wait_timeout: float = DEFAULT_WAIT) -> Any:
        """Run `fn` as sub-agent `sid`: slots, queueing, statistics. Used for both registered work and POA's own
        internal calls, so the hub's numbers are the real load."""
        if sid not in self.agents:
            raise HubNotFound(f"unknown sub-agent {sid}")
        st = self._state[sid]
        depth = getattr(_tls, "depth", 0)
        waited = 0.0
        if depth:                                           # nested: inline, never queue (no wait cycles)
            with st.cv:
                st.nested += 1
        else:
            waited = self._acquire(sid, priority, wait_timeout)
        _tls.depth = depth + 1
        t0 = time.perf_counter()
        try:
            out = fn()
            with st.cv:
                st.ok += 1
            return out
        except Exception as e:
            with st.cv:
                st.errors += 1
                st.last_error = f"{type(e).__name__}: {e}"[:300]
            raise
        finally:
            ms = (time.perf_counter() - t0) * 1000
            _tls.depth = depth
            with st.cv:
                st.calls += 1
                st.total_ms += ms
                st.max_ms = max(st.max_ms, ms)
                st.total_wait_ms += waited
                st.callers[":".join(caller.split(":")[:2])[:60]] += 1      # "agent:mochi", "poa:intake"
            if not depth:
                self._release(sid)

    def invoke(self, sid: str, payload: dict | None, caller: str = "anonymous", priority: float = 50,
               idempotency_key: str | None = None, wait_timeout: float = DEFAULT_WAIT) -> Any:
        """Validated call with a JSON-compatible payload (REST, MCP, other agents)."""
        spec = self.agents.get(sid)
        if spec is None:
            raise HubNotFound(f"unknown sub-agent {sid}; GET /api/hub lists them")
        try:
            inp = spec.input.model_validate(payload or {})
        except ValidationError as e:
            raise HubError(f"invalid input for {sid}: {e.errors(include_url=False)[:5]}")
        if not idempotency_key:
            return self.run(sid, lambda: spec.fn(self, inp, caller), caller, priority, wait_timeout)
        key = f"{sid}:{idempotency_key}"
        while True:
            with self._idem_lock:
                now = time.monotonic()
                for k in [k for k, (t, _) in self._idem.items() if now - t > IDEMPOTENCY_TTL]:
                    del self._idem[k]
                if key in self._idem:
                    with self._state[sid].cv:
                        self._state[sid].deduplicated += 1
                    return self._idem[key][1]
                ev = self._inflight.get(key)
                if ev is None:
                    ev = self._inflight[key] = threading.Event()
                    owner = True
                else:
                    owner = False
            if owner:
                break
            if not ev.wait(wait_timeout):                       # the first caller is still working
                raise HubBusy(f"{sid}: a call with this idempotency key is still running")
        try:
            out = self.run(sid, lambda: spec.fn(self, inp, caller), caller, priority, wait_timeout)
            with self._idem_lock:
                self._idem[key] = (time.monotonic(), out)
            return out
        finally:
            with self._idem_lock:
                self._inflight.pop(key, None)
            ev.set()

    def cached(self, key: str, build: Callable[[], Any]) -> Any:
        """Single-flight cache for expensive shared state (e.g. a project index): built once even if many callers
        ask at the same moment."""
        with self._cache_lock:
            if key in self._cache:
                return self._cache[key]
            ev = self._cache.get(("building", key))
            if ev is None:
                ev = self._cache[("building", key)] = threading.Event()
                owner = True
            else:
                owner = False
        if not owner:
            ev.wait(120)
            with self._cache_lock:
                if key in self._cache:
                    return self._cache[key]
            raise HubBusy("shared index is still being built; retry")
        try:
            value = build()
            with self._cache_lock:
                self._cache[key] = value
                if len([k for k in self._cache if not isinstance(k, tuple)]) > 32:   # bounded memory
                    oldest = next(k for k in self._cache if not isinstance(k, tuple) and k != key)
                    del self._cache[oldest]
            return value
        finally:
            with self._cache_lock:
                self._cache.pop(("building", key), None)
            ev.set()

    # ------------------------------------------------------------------ introspection
    def describe(self) -> list[dict]:
        out = []
        for sid, a in self.agents.items():
            st = self._state[sid]
            with st.cv:
                calls = st.calls
                out.append({"id": sid, "name": a.name, "layer": a.layer, "kind": a.kind, "does": a.does,
                            "checked_by": a.checked_by, "max_concurrency": a.max_concurrency,
                            "running": st.running, "waiting": len(st.waiting), "calls": calls, "ok": st.ok,
                            "errors": st.errors, "busy_rejections": st.busy, "nested_calls": st.nested,
                            "deduplicated": st.deduplicated, "peak_running": st.peak_running,
                            "peak_waiting": st.peak_waiting,
                            "avg_ms": round(st.total_ms / calls, 1) if calls else None,
                            "max_ms": round(st.max_ms, 1) if calls else None,
                            "avg_wait_ms": round(st.total_wait_ms / calls, 1) if calls else None,
                            "callers": dict(st.callers.most_common(6)), "last_error": st.last_error,
                            "input_schema": a.input.model_json_schema()})
        return out

    # ------------------------------------------------------------------ MCP (Streamable HTTP, JSON responses)
    def mcp(self, message: dict, caller: str) -> dict | None:
        """One JSON-RPC message: initialize, tools/list, tools/call (+ ping). Notifications get no response."""
        import json
        mid, method = message.get("id"), message.get("method", "")
        if mid is None:                                     # notification (e.g. notifications/initialized)
            return None

        def ok(result):
            return {"jsonrpc": "2.0", "id": mid, "result": result}

        if method == "initialize":
            return ok({"protocolVersion": message.get("params", {}).get("protocolVersion", "2025-06-18"),
                       "capabilities": {"tools": {"listChanged": False}},
                       "serverInfo": {"name": "poa-subagents", "version": "1.0"},
                       "instructions": "POA sub-agents: parsing, verification, redaction, e-mail triage, dedupe, "
                                       "prioritisation, code search and requirement extraction. Every tool is shared "
                                       "by all agents; a busy tool answers with an error you can retry."})
        if method == "ping":
            return ok({})
        if method == "tools/list":
            return ok({"tools": [{"name": a.id, "title": a.name, "description": f"{a.does} (checked by: {a.checked_by})"
                                  if a.checked_by else a.does, "inputSchema": a.input.model_json_schema()}
                                 for a in self.agents.values()]})
        if method == "tools/call":
            params = message.get("params", {}) or {}
            name, args = params.get("name", ""), params.get("arguments", {}) or {}
            meta = params.get("_meta", {}) or {}
            try:
                out = self.invoke(name, args, caller=caller, priority=float(meta.get("priority", 50)),
                                  idempotency_key=meta.get("idempotency_key"))
                data = out if isinstance(out, dict) else {"result": out}
                return ok({"content": [{"type": "text", "text": json.dumps(data, default=str)[:200000]}],
                           "structuredContent": data, "isError": False})
            except HubError as e:
                return ok({"content": [{"type": "text", "text": str(e)}], "isError": True})
            except Exception as e:  # noqa: BLE001 - a tool failure is a tool result, not a protocol error
                return ok({"content": [{"type": "text", "text": f"{type(e).__name__}: {e}"}], "isError": True})
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"method not found: {method}"}}


def b64(data: str) -> bytes:
    try:
        return base64.b64decode(data, validate=True)
    except ValueError:
        raise HubError("content_base64 is not valid base64")


__all__ = ["Hub", "HubBusy", "HubError", "HubNotFound", "In", "SubAgent", "Field", "b64"]
