"""POA <-> the memory agent (Nikhil Jaiswal): the project knowledge graph as an MCP server (JSON-RPC over HTTP),
against a mock that behaves like project-memory-ten.vercel.app/mcp as probed on 4 Dec 2026."""
from __future__ import annotations

import json

import httpx

from poa.flow.config import TeamAgent
from poa.flow.memory_mcp import MemoryMCP, read_answer, status_of
from test_team_flow import AGENTS, FakeTeam, make, start

URL = "https://memory.test/mcp?project=leave"
MKEY = "pm_intake_key_for_tests"


class MockMemory:
    """answers: feature key -> answer text (Markdown, 'Yes/Partly/No' first)."""

    def __init__(self, answers=None, current=True, sse=False, refuse=None, no_hits=()):
        self.answers, self.no_hits = answers or {}, set(no_hits)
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
        elif name == "search":
            key = args["task"].rsplit("/", 1)[-1]
            hits = [] if key in self.no_hits else [{"id": f"leave:dev:symbol:{key}", "type": "Symbol", "status": "fact"}]
            text = json.dumps({"project": "leave", "tool": "search", "result": hits})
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
    assert set(names) == {"graph_freshness", "search", "ask_project"} and names.count("ask_project") == 2
    asks = {c[1]["task"].rsplit("/", 1)[-1]: c[1] for c in mem.calls if c[0] == "ask_project"}
    assert set(asks) == {"R-001", "R-003"} and "Yes, Partly or No first" in asks["R-001"]["question"]
    assert "exact METHOD /path or node ID" in asks["R-001"]["question"]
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
    mem = MockMemory({"R-001": "**Partly.** The API exists (`POST /api/v1/leave/half-day`); no screen calls it."}, current=False, sse=True)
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


def test_search_first_partly_counts_and_unsure_routes_are_unconfirmed(tmp_path, monkeypatch):
    mem = MockMemory({"R-003": "Partly. The leave form exists (`POST /api/v1/leave` in leave-api/app/routes/leave.py:12); "
                               "half-day is missing."},
                     no_hits={"R-001"})
    p, clock, team = setup(tmp_path, monkeypatch, mem)
    rid = to_memory(p)
    asked = [c[1]["task"].rsplit("/", 1)[-1] for c in mem.calls if c[0] == "ask_project"]
    assert asked == ["R-003"]                                  # no search hit at all: missing, without an AI call
    by = {f["key"]: f for f in p.flow.p._latest_dict(rid, "memory_report")["features"]}
    assert by["R-001"]["status"] == "missing" and by["R-001"]["via"] == "search"
    assert by["R-003"]["status"] == "partial" and by["R-003"]["search_hits"] == ["leave:dev:symbol:R-003"]
    a = p.flow.open_ask(rid)                                   # "Partly" is asked about like "Yes"
    assert a["kind"] == "existing" and a["options"][0]["id"] == "R-003" and a["options"][0]["detail"].startswith("partly exists")


def test_reading_answers():
    unsure = read_answer("Partly. The alumni project has a mentorship_requests table and a POST /api/mentors/request "
                         "API endpoint implementation missing in the indexed graph results.")
    assert unsure["status"] == "unconfirmed" and unsure["unconfirmed"] == ["POST /api/mentors/request"] and not unsure["where"]
    sure = read_answer("Yes.\n- `POST /api/v1/mentors/{mentor_id}/request` (almuni-portal/app/api/routes/mentors.py:900)")
    assert sure["status"] == "exists" and "POST /api/v1/mentors/{mentor_id}/request" in sure["where"]
    assert read_answer("Yes, it looks like it exists.")["status"] == "unconfirmed"   # nothing exact behind the yes
    structured = read_answer(json.dumps({"verdict": "partial", "evidence": ["alumni:dev:route:POST /api/v1/x", "tests/test_x.py"],
                                         "missing": ["QR check-in"], "graph_commit": "wt-1"}))
    assert structured["status"] == "partial" and structured["tests"] == ["tests/test_x.py"] and "QR check-in" in structured["notes"]


def test_reindex_notice_marks_requests_checked_on_an_older_graph(tmp_path, monkeypatch):
    from poa.flow.engine import FlowError
    import pytest
    p, clock, team = setup(tmp_path, monkeypatch, MockMemory())
    rid = to_memory(p)
    out = p.flow.on_memory_reindexed({"project": "leave-portal", "branch": "dev", "commit": "wt-new", "previous_commit": "wt-abc123"})
    assert out["requests_marked"] == [rid] and p.settings(rid)["memory_graph_changed"]["to"] == "wt-new"
    assert p.flow.on_memory_reindexed({"project": "leave-portal", "commit": "wt-abc123"})["requests_marked"] == []
    assert p.flow.on_memory_reindexed({"project": "other", "commit": "wt-new"})["requests_marked"] == []
    with pytest.raises(FlowError):
        p.flow.on_memory_reindexed({"project": "leave-portal"})


def test_memory_findings_are_gap_evidence_when_no_code_is_scanned(tmp_path, monkeypatch):
    """Live test of 7 Dec 2026: with no code to scan (always so on serverless) the gap analysis was told 'NEW PROJECT'
    and classified everything NEW, although the memory agent had reported the feature as partly built."""
    mem = MockMemory({"R-003": "Partly. `POST /api/v1/leave/half-day` exists in leave-api/app/routes/leave.py:42; "
                               "no screen uses it."})
    p, clock, team = setup(tmp_path, monkeypatch, mem)
    rid = to_memory(p)
    a = p.flow.open_ask(rid)
    assert a["kind"] == "existing"
    p.flow.answer(rid, a["id"], ["R-003"], "", "priya")                      # still change it
    p.advance(rid)
    gap = p._latest_dict(rid, "gap")
    mev = [e for e in gap["evidence"] if e["id"].startswith("M-")]
    assert {e["name"] for e in mev} == {"POST /api/v1/leave/half-day", "leave-api/app/routes/leave.py:42"}
    assert any(e["kind"] == "ROUTE" for e in mev) and gap["profile"]["mode"] == "existing"
    assert gap["profile"]["revision"] == "memory:wt-abc123"
    assert not [i for i in gap["issues"] if i["code"] == "NOT_NEW_IN_NEW_PROJECT"]
    calls = [c for c in p.store.llm_calls(rid) if "gap" in c.get("purpose", "")] if hasattr(p.store, "llm_calls") else []
    for c in calls:
        assert "This is a NEW PROJECT" not in str(c.get("request") or c.get("user") or "")
