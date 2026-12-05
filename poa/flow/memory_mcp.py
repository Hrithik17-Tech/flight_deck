"""The memory agent (Nikhil Jaiswal): the project knowledge graph, served as an MCP server over HTTP.

  url        https://project-memory-ten.vercel.app/mcp?project=alumni   (the project is fixed by the URL and the key)
  key        Bearer key from the variable named in token_env (MEMORY_AGENT_KEY): POA uses the *intake* key, which may
             read only its own project. Never logged and never sent to the browser.

POA's MEMORY_CHECK question is answered per confirmed feature, a few at a time, within a time budget (the server's own
advice, memory-agent-answers.md, 4 Dec 2026):

  1. `search` (exact, free, no AI) with the feature's title and search terms. It matches any single word, so no hit at
     all means nothing like it exists: "missing", without an AI call.
  2. otherwise `ask_project` (AI, daily budget, at most ~50 s), "Yes / Partly / No" first, quoting exact routes and
     node IDs. A structured {"verdict", "evidence", "missing"} answer is used as soon as the server sends one.
  3. evidence rule: a route counts only when its exact `METHOD /path` or node ID appears as evidence. Routes in
     sentences that say they were not found are "unconfirmed", never "missing"; a Yes/Partly with no evidence at all
     becomes "unconfirmed".

The report is POA's usual memory report:

  {"features": [{"key", "status": exists|partial|missing|unconfirmed|unknown, "where": [...], "tests": [...],
                 "unconfirmed": [...], "notes"}], "revision": "<graph commit>", "graph_current": bool}

`graph_freshness` gives the commit; when the graph is behind, every feature says so (the server's own rule).
PROJECT_LOOKUP is not offered by this server (one project per key), so POA falls back to its project register.
"""
from __future__ import annotations

import itertools
import json
import os
import re
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from concurrent.futures import TimeoutError as FuturesTimeout

import httpx

from .envelope import key_for, new_id, now_iso
from .transport import Delivery

PROTOCOL = "memory-mcp"
MAX_FEATURES = int(os.environ.get("POA_MEMORY_MAX_FEATURES", "15"))
WORKERS = 5
BUDGET_S = float(os.environ.get("POA_MEMORY_BUDGET_S", "200"))     # stays inside Vercel's 300 s function limit

_FILE = re.compile(r"[\w./-]+\.(?:py|ts|tsx|js|jsx|sql|java|go|rb|cs|kt|php|vue)(?::\d+)?")
_ROUTE = re.compile(r"\b(?:GET|POST|PUT|PATCH|DELETE|PAGE) /[\w/{}.:-]*")
_NODE = re.compile(r"\b[\w-]+:[\w-]+:(?:symbol|table|column|route|screen|test|endpoint|spec)[:\w./{}-]*")


class MemoryError_(Exception):
    def __init__(self, msg: str, status: int = 0, temporary: bool = True):
        super().__init__(msg)
        self.status, self.temporary = status, temporary


class MemoryMCP:
    def __init__(self, agent, http: httpx.Client | None = None):
        self.agent, self.url, self.http = agent, agent.url, http or httpx.Client()
        self._ids = itertools.count(1)

    # ------------------------------------------------------------------ MCP over HTTP (JSON-RPC)
    def _h(self) -> dict:
        h = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
        if self.agent.token:
            h["Authorization"] = f"Bearer {self.agent.token}"
        return h

    def tool(self, name: str, args: dict, timeout: float | None = None) -> str:
        body = {"jsonrpc": "2.0", "id": next(self._ids), "method": "tools/call", "params": {"name": name, "arguments": args}}
        try:
            r = self.http.post(self.url, json=body, headers=self._h(), timeout=timeout or self.agent.timeout_s)
        except httpx.HTTPError as e:
            raise MemoryError_(f"{type(e).__name__}: {e}"[:300])
        if r.status_code >= 400:
            raise MemoryError_(f"HTTP {r.status_code}: {r.text[:300]}", r.status_code,
                               temporary=r.status_code in (408, 429, 500, 502, 503, 504))
        data = _rpc(r)
        if "error" in data:
            raise MemoryError_(f"MCP error: {data['error'].get('message', data['error'])}"[:300], temporary=False)
        res = data.get("result") or {}
        text = "".join(c.get("text", "") for c in res.get("content", []) if isinstance(c, dict))
        if res.get("isError"):
            raise MemoryError_(f"tool {name} failed: {text[:300]}", temporary=False)
        try:                                      # the server reports refusals inside the text: {"error": 403, ...}
            j = json.loads(text)
            if isinstance(j, dict) and isinstance(j.get("error"), int):
                raise MemoryError_(f"memory server {j['error']}: {str(j.get('detail', ''))[:300]}", j["error"],
                                   temporary=j["error"] >= 500)
        except ValueError:
            pass
        return text

    # ------------------------------------------------------------------ POA's messages
    def send(self, wire: dict) -> Delivery:
        if wire.get("type") != "question" or wire.get("stage") != "MEMORY_CHECK":
            return Delivery(True)                 # PROJECT_LOOKUP, commands: not offered; POA uses its own fallback
        p = wire.get("payload") or {}
        task = wire.get("tdrf_id") or wire.get("request_id", "")
        extra = {"project": p["memory_project"]} if p.get("memory_project") else {}
        try:
            fresh = json.loads(self.tool("graph_freshness", {"question": "is the graph current?", "task": task, **extra}))
        except MemoryError_ as e:
            if not e.temporary:
                return Delivery(False, error=str(e), status=e.status, temporary=False)
            fresh = {}
        except ValueError:
            fresh = {}
        current = bool(fresh.get("current", True))
        revision = ", ".join(str(r.get("indexed_commit")) for r in fresh.get("repos", []) if isinstance(r, dict) and r.get("indexed_commit"))

        feats = [f for f in p.get("features", []) if isinstance(f, dict)]
        todo, skipped = feats[:MAX_FEATURES], feats[MAX_FEATURES:]
        out: dict[str, dict] = {}
        errors: list[MemoryError_] = []
        pool = ThreadPoolExecutor(max_workers=WORKERS)
        futs = {pool.submit(self._check, f, p.get("project", ""), task, extra): f for f in todo}
        try:
            for fut in as_completed(futs, timeout=BUDGET_S):
                f = futs[fut]
                try:
                    out[f["key"]] = fut.result()
                except MemoryError_ as e:
                    errors.append(e)
                    out[f["key"]] = _unknown(f, f"the memory agent could not answer: {e}")
        except FuturesTimeout:
            pass
        finally:
            pool.shutdown(wait=False, cancel_futures=True)
        if todo and len(errors) == len(todo):     # nothing answered: let the outbox retry or reject
            e = errors[0]
            return Delivery(False, error=str(e), status=e.status, temporary=e.temporary)
        report = []
        for f in feats:
            r = out.get(f["key"]) or _unknown(f, "not checked: too many features in one request" if f in skipped
                                                 else "not checked: the memory agent took too long")
            if not current:
                r["notes"] = ("The memory graph is behind the code; check the branch for anything newer. " + r["notes"]).strip()
            report.append(r)
        reply = {"schema": "poa.msg/v1", "message_id": new_id(), "request_id": wire.get("request_id", ""), "from": "memory",
                 "to": "poa", "type": "result", "stage": "MEMORY_CHECKED", "seq": 0,
                 "reply_to": wire.get("message_id", ""), "sent_at": now_iso(),
                 "idempotency_key": key_for("memory-mcp", wire.get("message_id"), revision),
                 "payload": {"features": report, "revision": revision or "unknown", "graph_current": current,
                             "source": "project-knowledge-graph (MCP)"}}
        return Delivery(True, [reply], status=200)

    def _check(self, f: dict, project: str, task: str, extra: dict) -> dict:
        started = time.monotonic()
        tkey = f"{task}/{f.get('key', '')}"
        base = {"key": f.get("key", ""), "feature": f.get("title", ""), "unconfirmed": []}
        terms = " ".join([f.get("title", ""), *[str(h) for h in f.get("search_hints", [])][:8]])[:300]
        hits: list[dict] | None = None
        try:                                          # 1. free and exact: is there anything at all?
            res = json.loads(self.tool("search", {"q": terms, "question": "anything like this feature?", "task": tkey, **extra}))
            hits = [h for h in (res.get("result") or []) if isinstance(h, dict)] if isinstance(res, dict) else None
        except (MemoryError_, ValueError):
            hits = None                               # search failed: ask the AI anyway
        if hits == []:
            return {**base, "status": "missing", "where": [], "tests": [], "via": "search",
                    "notes": f"No match in the project graph for: {terms}", "seconds": round(time.monotonic() - started, 1)}
        what = f.get("title", "") + (f" — {f['description']}" if f.get("description") else "")
        q = (f"Does the {project or 'project'} project already have this: {what[:1500]}\n"
             f"Answer Yes, Partly or No first. Then list the screens, APIs, tables and tests that already exist for it, "
             f"quoting the exact METHOD /path or node ID of each, and say what is missing.")
        text = self.tool("ask_project", {"question": q, "task": tkey, "style": "short", **extra})
        out = {**base, **read_answer(text), "via": "ask_project", "seconds": round(time.monotonic() - started, 1)}
        if hits:
            out["search_hits"] = [h.get("id") for h in hits[:5] if h.get("id")]
        return out


def _rpc(r: httpx.Response) -> dict:
    """A JSON-RPC reply, sent as plain JSON or as server-sent events."""
    if "text/event-stream" in r.headers.get("content-type", ""):
        for line in r.text.splitlines():
            if line.startswith("data:"):
                try:
                    d = json.loads(line[5:].strip())
                except ValueError:
                    continue
                if isinstance(d, dict) and ("result" in d or "error" in d):
                    return d
        return {"error": {"message": "no JSON-RPC reply in the event stream"}}
    try:
        return r.json()
    except ValueError:
        return {"error": {"message": f"not JSON: {r.text[:200]}"}}


UNSURE = re.compile(r"missing in the indexed|not (?:be )?found|could not find|couldn't find|no (?:such|matching) |"
                    r"not (?:present|indexed)|does not (?:appear|exist)|unclear|not highlighted", re.I)


def read_answer(text: str) -> dict:
    """status, evidence and notes from one ask_project answer (structured JSON when the server sends it)."""
    try:
        j = json.loads(text)
    except ValueError:
        j = None
    if isinstance(j, dict) and isinstance(j.get("result"), dict):
        j = j["result"]
    if isinstance(j, dict) and j.get("verdict") in ("exists", "partial", "missing"):
        ev = [str(e) for e in j.get("evidence") or []]
        return {"status": j["verdict"], "where": ev[:12], "tests": [e for e in ev if "test" in e.lower()],
                "notes": ("Missing: " + "; ".join(map(str, j.get("missing") or [])) if j.get("missing") else "")[:2000],
                "graph_commit": j.get("graph_commit", "")}
    status = status_of(text)
    unsure_lines = [ln for ln in re.split(r"(?<=[.!?])\s+|\n", text) if UNSURE.search(ln)]
    unconfirmed = [e for ln in unsure_lines for e in _evidence(ln)]
    where = [e for e in _evidence(text) if e not in unconfirmed]
    if status in ("exists", "partial") and not where:
        status = "unconfirmed"                    # a Yes/Partly with nothing exact behind it
    return {"status": status, "where": where, "tests": [w for w in where if "test" in w.lower()],
            "unconfirmed": list(dict.fromkeys(unconfirmed))[:12], "notes": text.strip()[:2000]}


def status_of(text: str) -> str:
    first = next((ln for ln in text.splitlines() if ln.strip()), "")
    w = re.sub(r"[^a-z ]", " ", first.lower()).split()
    w0 = w[0] if w else ""
    if w0 in ("partly", "partially", "partial", "somewhat"):
        return "partial"
    if w0 == "yes":
        return "exists"
    if w0 == "no":
        return "missing"
    return "unknown"


def _evidence(text: str) -> list[str]:
    seen: list[str] = []
    for rx in (_ROUTE, _FILE, _NODE):
        for m in rx.findall(text):
            if m not in seen:
                seen.append(m)
    return seen[:12]


def _unknown(f: dict, why: str) -> dict:
    return {"key": f.get("key", ""), "feature": f.get("title", ""), "status": "unknown", "where": [], "tests": [], "notes": why}
