"""Knowledge-graph lookup sub-agent: asks the TDRF project knowledge graph's memory gateway when it is configured.

The gateway (built by the knowledge-graph team) is an MCP server with tools such as get_table, who_writes,
endpoint_impl, callers_of, tests_for and similar_feature. Every answer carries the commit the graph was built from.
Configure:
  POA_KG_GATEWAY_URL     the gateway's MCP endpoint (Streamable HTTP)
  POA_KG_GATEWAY_TOKEN   bearer token (optional)
  POA_KG_PROJECT / POA_DEFAULT_BRANCH   project and branch sent with every call (default branch: dev)
Without a gateway the sub-agent answers from POA's own read-only project scan (code-search), and says so.
The gateway's exact argument names are not published yet; POA sends {project, branch, name, query} and passes
through any extra arguments the caller gives.
"""
from __future__ import annotations

import itertools
import os

TOOLS = ("get_table", "who_writes", "endpoint_impl", "callers_of", "tests_for", "similar_feature")
_ids = itertools.count(1)


def configured() -> bool:
    return bool(os.environ.get("POA_KG_GATEWAY_URL"))


def call(tool: str, args: dict, timeout: float = 15.0) -> dict:
    import httpx
    url = os.environ["POA_KG_GATEWAY_URL"]
    headers = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}
    if os.environ.get("POA_KG_GATEWAY_TOKEN"):
        headers["Authorization"] = f"Bearer {os.environ['POA_KG_GATEWAY_TOKEN']}"
    with httpx.Client(timeout=timeout, headers=headers) as c:
        init = c.post(url, json={"jsonrpc": "2.0", "id": next(_ids), "method": "initialize",
                                 "params": {"protocolVersion": "2025-06-18", "capabilities": {},
                                            "clientInfo": {"name": "poa", "version": "1.0"}}})
        init.raise_for_status()
        sid = init.headers.get("mcp-session-id")
        if sid:
            c.headers["mcp-session-id"] = sid
        c.post(url, json={"jsonrpc": "2.0", "method": "notifications/initialized"})
        r = c.post(url, json={"jsonrpc": "2.0", "id": next(_ids), "method": "tools/call",
                              "params": {"name": tool, "arguments": args}})
        r.raise_for_status()
        body = r.json() if r.headers.get("content-type", "").startswith("application/json") else _sse_json(r.text)
    if "error" in body:
        raise RuntimeError(f"gateway error: {body['error'].get('message')}")
    res = body.get("result", {})
    if res.get("isError"):
        raise RuntimeError("gateway tool error: " + " ".join(x.get("text", "") for x in res.get("content", [])))
    return res.get("structuredContent") or {"content": [x.get("text", "") for x in res.get("content", [])]}


def _sse_json(text: str) -> dict:
    import json
    for line in text.splitlines():
        if line.startswith("data:"):
            return json.loads(line[5:].strip())
    return {}


def lookup(hub, tool: str, name: str, run_id: str = "", extra: dict | None = None, caller: str = "poa") -> dict:
    if tool not in TOOLS:
        raise ValueError(f"unknown graph tool {tool}; one of {', '.join(TOOLS)}")
    project = os.environ.get("POA_KG_PROJECT") or (hub.p.store.run(run_id)["project_id"] if run_id else "")
    if configured():
        args = {"project": project, "branch": os.environ.get("POA_DEFAULT_BRANCH", "dev"), "name": name, "query": name,
                **(extra or {})}
        return {"source": "knowledge-graph gateway", "tool": tool, "answer": call(tool, args)}
    if not run_id:
        return {"source": "none", "tool": tool, "answer": None,
                "note": "no knowledge-graph gateway configured (POA_KG_GATEWAY_URL) and no run to scan"}
    hits = hub.invoke("code-search", {"run_id": run_id, "query": name, "limit": 15}, caller=caller)
    if tool == "tests_for":
        hits["hits"] = [h for h in hits["hits"] if h["kind"] == "TEST"]
    elif tool == "get_table":
        hits["hits"] = [h for h in hits["hits"] if h["kind"] == "SQL_OBJECT"]
    return {"source": "POA project scan (fallback: no gateway configured)", "tool": tool, "revision": hits["revision"],
            "answer": hits["hits"],
            "note": "text search over the scanned snapshot, not graph edges: treat as a hint, like a 'proposed' fact"}
