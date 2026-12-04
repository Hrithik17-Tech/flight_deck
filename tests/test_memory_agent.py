"""POA <-> the memory agent (Nikhil Jaiswal): the project knowledge graph as an MCP server (JSON-RPC over HTTP),
against a mock that behaves like project-memory-ten.vercel.app/mcp as probed on 4 Dec 2026."""
from __future__ import annotations

import json

import httpx

from poa.flow.config import TeamAgent
from poa.flow.memory_mcp import MemoryMCP, status_of
from test_team_flow import AGENTS, FakeTeam, make, start

URL = "https://memory.test/mcp?project=leave"
MKEY = "pm_intake_key_for_tests"


class MockMemory:
    """answers: feature key -> answer text (Markdown, 'Yes/Partly/No' first)."""

    def __init__(self, answers=None, current=True, sse=False, refuse=None):
        self.answers = answers or {}
        self.current, self.sse, self.refuse = current, sse, refuse
        self.calls: list[tuple[str, dict]] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.headers.get("authorization") != f"Bearer {MKEY}":
            return httpx.Response(401, json={"detail": "missing or wrong key"})
        body = json.loads(request.content)
        name, args = body["params"]["name"], body["params"]["arguments"]
        self.calls.append((name, args))
        if self.refuse:
            text = json.dumps({"error": self.refuse, "detail": "{\"detail\":\"intake-agent may not read project x\"}"})
        elif name == "graph_freshness":
            text = json.dumps({"project": "leave", "current": self.current,
                               "repos": [{"repo": "leave-api", "indexed_commit": "wt-abc123", "status": "ok"}]})
        else:
            key = args["task"].rsplit("/", 1)[-1]
            text = self.answers.get(key, "No\n\n- nothing like it in the code graph.\n\n_(log #1, graph current: True)_")
        reply = {"jsonrpc": "2.0", "id": body["id"], "result": {"content": [{"type": "text", "text": text}], "isError": False}}
        if self.sse:
            return httpx.Response(200, text=f"event: message\ndata: {json.dumps(reply)}\n\n",
                                  headers={"content-type": "text/event-stream"})
        return httpx.Response(200, json=reply)


def setup(tmp_path, monkeypatch, mem: MockMemory):
    agents = {"agents": {**AGENTS["agents"], "memory": {"url": URL, "protocol": "memory-mcp", "token_env": "MEMORY_AGENT_KEY"}}}
    monkeypatch.setenv("MEMORY_AGENT_KEY", MKEY)
    team = FakeTeam(exists=())
    p, clock = make(tmp_path, monkeypatch, team, agents)
    p.flow.memory_http = httpx.Client(transport=httpx.MockTransport(mem))
    return p, clock, team


def to_memory(p):
    rid = start(p)
    p.flow.answer(rid, p.flow.open_ask(rid)["id"], ["R-001", "R-003"], "", "priya")
    p.advance(rid)
    a = p.flow.open_ask(rid)
    if a and a["kind"] == "project":                       # asked only when the register cannot tell
        p.flow.answer(rid, a["id"], ["leave-portal"], "", "priya")
        p.advance(rid)
    assert p.store.run(rid)["project_id"] == "leave-portal"
    return rid


def test_memory_graph_answers_each_feature_and_existing_work_is_asked_about(tmp_path, monkeypatch):
    mem = MockMemory({"R-003": "Yes, it exists.\n\n- `POST /api/v1/leave/half-day` in leave-api/app/routes/leave.py:42\n"
                               "- covered by tests/test_leave.py:10\n- node leave:dev:symbol:HalfDayLeave"})
    p, clock, team = setup(tmp_path, monkeypatch, mem)
    rid = to_memory(p)
    names = [c[0] for c in mem.calls]
    assert set(names) == {"graph_freshness", "ask_project"} and names.count("ask_project") == 2   # one per confirmed feature
    asks = {c[1]["task"].rsplit("/", 1)[-1]: c[1] for c in mem.calls if c[0] == "ask_project"}
    assert set(asks) == {"R-001", "R-003"} and "Yes, Partly or No first" in asks["R-001"]["question"]
    assert not any(w["to"] == "memory" for w in team.sent)                       # nothing went over poa.msg/v1
    rep = p.flow.p._latest_dict(rid, "memory_report")
    by = {f["key"]: f for f in rep["features"]}
    assert rep["revision"] == "wt-abc123" and by["R-001"]["status"] == "missing" and by["R-003"]["status"] == "exists"
    assert "POST /api/v1/leave/half-day" in by["R-003"]["where"] and "leave-api/app/routes/leave.py:42" in by["R-003"]["where"]
    assert "tests/test_leave.py:10" in by["R-003"]["tests"]
    a = p.flow.open_ask(rid)                                                       # the requester decides about R-003
    assert a["kind"] == "existing" and [o["id"] for o in a["options"]] == ["R-003"]
    assert "Memory agent answer (revision wt-abc123)" in p.flow.memory_context(rid)


def test_refused_or_unreachable_memory_is_not_a_silent_pass(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMORY_AGENT_KEY", MKEY)
    agent = TeamAgent("memory", "Memory agent", url=URL, token_env="MEMORY_AGENT_KEY", protocol="memory-mcp")
    wire = {"request_id": "RUN-1", "message_id": "m1", "type": "question", "stage": "MEMORY_CHECK",
            "payload": {"project": "leave", "features": [{"key": "R-001", "title": "Half-day leave"}]}}
    d = MemoryMCP(agent, httpx.Client(transport=httpx.MockTransport(MockMemory(refuse=403)))).send(wire)
    assert not d.ok and d.status == 403 and not d.temporary                      # wrong project for the key: no retries
    monkeypatch.setenv("MEMORY_AGENT_KEY", "wrong")
    d = MemoryMCP(agent, httpx.Client(transport=httpx.MockTransport(MockMemory()))).send(wire)
    assert not d.ok and d.status == 401 and not d.temporary

    def down(request):
        raise httpx.ConnectError("down")
    monkeypatch.setenv("MEMORY_AGENT_KEY", MKEY)
    d = MemoryMCP(agent, httpx.Client(transport=httpx.MockTransport(down))).send(wire)
    assert not d.ok and d.temporary                                              # the outbox retries later


def test_stale_graph_and_event_stream_replies(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMORY_AGENT_KEY", MKEY)
    agent = TeamAgent("memory", "Memory agent", url=URL, token_env="MEMORY_AGENT_KEY", protocol="memory-mcp")
    mem = MockMemory({"R-001": "**Partly.** The API exists; no screen calls it."}, current=False, sse=True)
    wire = {"request_id": "RUN-1", "message_id": "m1", "type": "question", "stage": "MEMORY_CHECK",
            "payload": {"project": "leave", "memory_project": "leave", "features": [{"key": "R-001", "title": "Half-day leave"}]}}
    d = MemoryMCP(agent, httpx.Client(transport=httpx.MockTransport(mem))).send(wire)
    f = d.replies[0]["payload"]["features"][0]
    assert d.ok and f["status"] == "partial" and f["notes"].startswith("The memory graph is behind")
    assert d.replies[0]["payload"]["graph_current"] is False
    assert all(c[1].get("project") == "leave" for c in mem.calls)
    lookup = MemoryMCP(agent, httpx.Client(transport=httpx.MockTransport(mem))).send({**wire, "stage": "PROJECT_LOOKUP"})
    assert lookup.ok and lookup.replies == []                                    # POA falls back to its project register
    assert [status_of(t) for t in ("Yes, the project ...", "No\n- none", "Partially: API only", "It depends")] == \
        ["exists", "missing", "partial", "unknown"]
