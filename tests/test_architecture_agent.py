"""POA <-> the Architecture Agent (Raj Shrivastav), against a mock that follows Architecture-agent-API.md:
start a run, poll it, fetch the document, manager approval in POA, hand-off to the Jira agent, failures."""
from __future__ import annotations

import json

import httpx
import pytest

from test_team_flow import AGENTS, FakeTeam, approve_if_needed, make, start

BASE = "https://arch.test"
KEY = "arch-key-for-tests"


class MockArchitecture:
    """Raj's API as documented: auth, required fields, idempotent request_id, 409 on a different task_key, status flow."""

    def __init__(self, statuses=("awaiting_input", "in_progress", "completed"), gate="pending_approval", fail_start=None):
        self.runs, self.requests, self.statuses, self.gate, self.fail_start = {}, [], list(statuses), gate, fail_start
        self.polls = 0

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/health":
            return httpx.Response(200, json={"ok": True, "problem": None})
        auth = request.headers.get("authorization", "")
        if auth != f"Bearer {KEY}":
            return httpx.Response(401, json={"detail": "missing or wrong API key"})
        if request.method == "POST" and request.url.path == "/api/tdrf/request":
            if self.fail_start:
                return httpx.Response(self.fail_start, json={"detail": "provider overloaded"})
            body = json.loads(request.content)
            self.requests.append(body)
            problems = [f"{f} is required" for f in ("request_id", "build") if not body.get(f)]
            if problems:
                return httpx.Response(422, json={"detail": {"problems": problems}})
            rid = body["request_id"]
            if rid in self.runs:
                run = self.runs[rid]
                if run["task_key"] != body.get("task_key", rid):
                    return httpx.Response(409, json={"detail": "request_id already used for another task_key"})
                if run["status"] != "failed":
                    return httpx.Response(200, json={**self._view(run), "existing": True})
            sid = f"s{len(self.runs) + 1:04d}"
            self.runs[rid] = run = {"session_id": sid, "task_key": body.get("task_key", rid), "status": "awaiting_input", "i": 0}
            return httpx.Response(200, json={**self._view(run), "waiting_for": "answers", "events": [], "usage": {}})
        run = next((r for r in self.runs.values() if f"/api/session/{r['session_id']}/" in request.url.path), None)
        if run is None:
            return httpx.Response(404, json={"detail": "unknown session"})
        if request.url.path.endswith("/result"):
            self.polls += 1
            run["status"] = self.statuses[min(run["i"], len(self.statuses) - 1)]
            run["i"] += 1
            return httpx.Response(200, json={"request_id": "x", "task_key": run["task_key"], "status": run["status"],
                                             "status_detail": "model turn failed" if run["status"] == "failed" else "",
                                             "session_id": run["session_id"], "decision_log": [{"id": "B1"}],
                                             "standards_compliance": {"total": 62, "met": 58, "exception": 4},
                                             "key_decisions": ["Extend the leave service; no new database"],
                                             "open_questions": [], "gate": {"state": self.gate}})
        if request.url.path.endswith("/document.json"):
            return httpx.Response(200, json={"app_name": "Leave portal", "components": [{"name": "Leave API", "status": "Changed"}],
                                             "decision_log": [], "standards_compliance": {"total": 62}})
        return httpx.Response(404, json={"detail": "not found"})

    def _view(self, run):
        sid = run["session_id"]
        return {"session_id": sid, "status": run["status"],
                "links": {"ui": f"{BASE}/?session={sid}", "result": f"{BASE}/api/session/{sid}/result",
                          "document": f"{BASE}/api/session/{sid}/document", "document_json": f"{BASE}/api/session/{sid}/document.json"}}


def setup(tmp_path, monkeypatch, arch: MockArchitecture, tdrf_connected=True):
    agents = {"agents": {**AGENTS["agents"],
                         "architecture": {"url": BASE, "protocol": "architecture-api", "token_env": "ARCH_AGENT_API_KEY"},
                         **({} if tdrf_connected else {"tdrf": {"url": ""}})}}
    monkeypatch.setenv("ARCH_AGENT_API_KEY", KEY)
    team = FakeTeam(exists=())
    p, clock = make(tmp_path, monkeypatch, team, agents)
    p.flow.arch_http = httpx.Client(transport=httpx.MockTransport(arch))
    return p, clock, team


def to_handoff(p):
    rid = start(p)
    p.flow.answer(rid, p.flow.open_ask(rid)["id"], ["R-001", "R-003"], "", "priya")
    p.advance(rid)
    p.flow.answer(rid, p.flow.open_ask(rid)["id"], ["leave-portal"], "", "priya")
    p.advance(rid)
    assert approve_if_needed(p, rid) == "HANDED_OFF"
    return rid


def poll(p, clock, times=1):
    for _ in range(times):
        clock["t"] += 50
        p.flow.tick()


def test_architecture_run_from_request_to_jira(tmp_path, monkeypatch):
    arch = MockArchitecture()
    p, clock, team = setup(tmp_path, monkeypatch, arch)
    rid = to_handoff(p)
    # the TDRF agent reported TDRF_CREATED, so POA started the architecture run in the API's own format
    assert len(arch.requests) == 1
    body = arch.requests[0]
    assert body["request_id"] == "TDRF-00312" and body["task_key"] == rid
    assert "R-001" in body["build"] and "R-003" in body["build"] and "R-002" not in body["build"]
    assert body["project"]["name"] == "leave-portal" and body["existing"][0]["name"] == "leave-api"
    assert body["context"][0]["name"] == "poa-architecture-brief.md" and body["context"][0]["text"]
    s = p.settings(rid)
    assert s["arch"]["session_id"] == "s0001" and s["agent_status"]["architecture"]["links"]["ui"].endswith("session=s0001")
    # polling: waiting for the developer, then working, then the document is ready
    poll(p, clock)
    assert p.settings(rid)["agent_status"]["architecture"]["state"] == "awaiting_input"
    poll(p, clock)
    assert p.settings(rid)["agent_status"]["architecture"]["state"] == "in_progress"
    clock["t"] += 10                                                     # within 45 s: no extra poll
    p.flow.tick()
    assert arch.polls == 2
    poll(p, clock)
    assert p.settings(rid)["pipeline_stage"] == "ARCH_DRAFTED"
    doc = p._latest_dict(rid, "architecture_doc")
    assert doc["document"]["app_name"] == "Leave portal"
    a = p.flow.open_ask(rid, blocking_only=False)
    assert a["kind"] == "arch_approval" and a["meta"]["for"] == "rahul" and "58/62" in a["options"][0]["detail"]
    # the manager approves in POA: ARCH_APPROVED, and the architecture goes to the Jira agent
    p.flow.answer(rid, a["id"], ["approve"], "", "rahul")
    assert p.settings(rid)["pipeline_stage"] == "ARCH_APPROVED"
    jira = [w for w in team.sent if w["to"] == "jira" and w["stage"] == "ARCH_APPROVED"]
    assert len(jira) == 1 and jira[0]["payload"]["architecture"]["components"][0]["status"] == "Changed"
    polls = arch.polls
    poll(p, clock, 2)
    assert arch.polls == polls                                          # finished: no more polling
    assert not any(i["kind"] == "WRONG_SENDER" for i in p.store.incidents_list(rid))


def test_poa_starts_architecture_itself_when_tdrf_agent_is_not_connected(tmp_path, monkeypatch):
    arch = MockArchitecture(gate="approved")
    p, clock, team = setup(tmp_path, monkeypatch, arch, tdrf_connected=False)
    rid = to_handoff(p)
    assert len(arch.requests) == 1 and arch.requests[0]["request_id"] == rid   # no TDRF id yet: POA's request id
    assert any("TDRF agent is not connected" in e["reason"] for e in p.store.events(rid))
    poll(p, clock, 3)
    # approved on the Architecture Agent's own gate: no question for the manager, straight to Jira
    assert p.settings(rid)["pipeline_stage"] == "ARCH_APPROVED"
    assert not [a for a in p.flow.asks(rid) if a["kind"] == "arch_approval"]
    assert any(w["to"] == "jira" and w["stage"] == "ARCH_APPROVED" for w in team.sent)


def test_failed_run_is_retried_with_the_same_request_then_escalated(tmp_path, monkeypatch):
    arch = MockArchitecture(statuses=("failed",))
    p, clock, team = setup(tmp_path, monkeypatch, arch)
    rid = to_handoff(p)
    poll(p, clock)                                                       # failed -> the same request again
    assert len(arch.requests) == 2 and arch.requests[0]["request_id"] == arch.requests[1]["request_id"]
    assert p.settings(rid)["arch"]["attempts"] == 2
    arch.statuses = ["failed"]
    arch.runs["TDRF-00312"]["status_detail"] = "again"
    poll(p, clock)
    errors = [i for i in p.store.incidents_list(rid) if i["kind"] == "AGENT_ERROR" and i["agent"] == "architecture"]
    assert errors and any("a person decides" in i["action"] for i in errors)


def test_changes_requested_and_auth_failure(tmp_path, monkeypatch):
    arch = MockArchitecture()
    p, clock, team = setup(tmp_path, monkeypatch, arch)
    rid = to_handoff(p)
    poll(p, clock, 3)
    a = p.flow.open_ask(rid, blocking_only=False)
    p.flow.answer(rid, a["id"], ["changes"], "Use the existing approval service instead of a new queue", "rahul")
    inc = next(i for i in p.store.incidents_list(rid, "open") if i["kind"] == "ARCH_CHANGES")
    assert "existing approval service" in inc["detail"] and p.settings(rid)["pipeline_stage"] == "ARCH_DRAFTED"
    assert not any(w["to"] == "jira" and w["stage"] == "ARCH_APPROVED" for w in team.sent)
    # a wrong key is refused by the agent: POA raises it instead of retrying forever
    arch2 = MockArchitecture()
    (tmp_path / "b").mkdir()
    p2, clock2, _ = setup(tmp_path / "b", monkeypatch, arch2)
    monkeypatch.setenv("ARCH_AGENT_API_KEY", "wrong")
    to_handoff(p2)
    assert any(i["kind"] == "AGENT_REJECTED" and i["agent"] == "architecture" for i in p2.store.incidents_list())
