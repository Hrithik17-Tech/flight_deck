"""The team pipeline (poa.flow): scope and project questions, memory agent, TDRF hand-off, two-way messages, the flow
monitor and the resolver. Team agents are simulated by a fake transport; nothing leaves the test."""
from __future__ import annotations

import json
import re

import pytest
from fastapi.testclient import TestClient

from poa.contracts import RequirementSet
from poa.flow.engine import FlowError, parse_choices
from poa.flow.monitor import find_cycle
from poa.flow.transport import Delivery
from poa.llm.service import FakeBackend, LLMService, ModelConfig
from poa.pipeline import Pipeline
from poa.planning.registry import load_registry
from poa.policy.engine import load_policy
from poa.server import create_app
from poa.store.db import Store
from conftest import DEMO, INPUTS, ROOT, analysis_response, gap_response, plan_response

PROJECTS = {"projects": {"leave-portal": {"repos": ["leave-api"], "keywords": ["leave", "approval"], "product_owner": "anita",
                                          "manager": "rahul", "jira_key": "LP"},
                         "hrms-core": {"repos": ["hrms"], "keywords": ["leave", "employee"], "product_owner": "omar"}}}
AGENTS = {"agents": {a: {"url": f"https://{a}.test/messages"} for a in
                     ("memory", "tdrf", "architecture", "jira", "git", "coding", "testing", "handoff")}}


class FakeTeam:
    """Plays the team agents. memory: 'sync' answers at once, 'silent' acknowledges only, 'down' fails."""

    def __init__(self, memory="sync", exists=("R-002",)):
        self.memory, self.exists, self.sent, self.fail = memory, set(exists), [], {}
        self.seq = 0

    def reply(self, wire, sender, type_, stage, payload, **kw):
        self.seq += 1
        return {"schema": "poa.msg/v1", "message_id": f"MSG-{sender[:3]}{self.seq}", "request_id": wire["request_id"],
                "from": sender, "to": "poa", "type": type_, "stage": stage, "seq": self.seq, "reply_to": wire["message_id"],
                "idempotency_key": f"{sender}-{self.seq}", "payload": payload, **kw}

    def __call__(self, agent, wire):
        self.sent.append(wire)
        if agent.id in self.fail:
            return self.fail[agent.id]
        if agent.id == "memory":
            if self.memory == "down":
                return Delivery(False, error="ConnectError: refused", temporary=True)
            if wire["stage"] == "PROJECT_LOOKUP":
                return Delivery(True, [self.reply(wire, "memory", "result", "", {"projects": [
                    {"project": "leave-portal", "match": 0.71, "why": "leave approval code"},
                    {"project": "hrms-core", "match": 0.64, "why": "employee records"}]})])
            if wire["stage"] == "MEMORY_CHECK" and self.memory == "sync":
                feats = [{"key": f["key"], "status": "exists" if f["key"] in self.exists else "new",
                          "where": ["src/leave/service.py:40"] if f["key"] != "R-003" else ["src/reports/monthly.py"]}
                         for f in wire["payload"]["features"]]
                return Delivery(True, [self.reply(wire, "memory", "result", "MEMORY_CHECKED",
                                                  {"features": feats, "revision": "leave-portal@abc123"})])
            return Delivery(True)
        if agent.id == "tdrf" and wire["type"] == "handoff":
            return Delivery(True, [self.reply(wire, "tdrf", "result", "TDRF_CREATED",
                                              {"tdrf_id": "TDRF-00312", "assigned_to": wire["payload"]["requester"] or wire["payload"]["fallback_owner"]},
                                              tdrf_id="TDRF-00312")])
        return Delivery(True)


def planner(r):
    """The sample planner, keeping only tasks for requirements still in scope."""
    keys = set(re.findall(r"R-00\d", r.user))
    out = plan_response(r)
    out["tasks"] = [t for t in out["tasks"] if set(t["requirement_keys"]) <= keys]
    for t in out["tasks"]:
        t["depends_on"] = [d for d in t["depends_on"] if any(x["key"] == d for x in out["tasks"])]
    return out


def make(tmp_path, monkeypatch, team: FakeTeam, agents=AGENTS):
    monkeypatch.setenv("POA_PROJECTS", json.dumps(PROJECTS))
    monkeypatch.setenv("POA_TEAM_AGENTS", json.dumps(agents))
    for k in ("POA_NOTIFY_WEBHOOK", "POA_DASHBOARD_USERS", "POA_AGENT_TOKEN"):
        monkeypatch.delenv(k, raising=False)

    def analyst(r):
        if r.purpose.startswith("gap"):
            return gap_response(r)
        return analysis_response(clarified='kind="CLARIFICATION"' in r.user)
    store = Store(f"sqlite:///{(tmp_path / 'poa.db').as_posix()}")
    p = Pipeline(store=store, llm=LLMService(FakeBackend({"analyst": analyst, "planner": planner}), ModelConfig(), store),
                 policy=load_policy(ROOT / "config" / "policy.toml"), agents=load_registry(ROOT / "agents"), home=tmp_path)
    p.flow.transport = team
    clock = {"t": 1_000_000.0}
    p.flow.clock = lambda: clock["t"]
    return p, clock


def start(p, requester="priya@acme.com", channel="email"):
    rid = p.start("Leave changes", [INPUTS / "leave-enhancements-brd.md", INPUTS / "hr-sync-meeting.vtt"], [], None,
                  channel=channel, requester=requester, flow="team")
    p.advance(rid)
    assert p.store.run(rid)["status"] == "AWAITING_CLARIFICATION"
    p.clarify(rid, "Threshold is 5 working days.", "priya")
    p.advance(rid)
    return rid


def approve_if_needed(p, rid):
    st = p.store.run(rid)["status"]
    if st in ("AWAITING_PLAN_APPROVAL", "PLAN_INVALID"):
        p.approve_plan(rid, "alice", "ok", accept_issues=True)
    return p.store.run(rid)["status"]


# ---------------------------------------------------------------------------- the happy path, end to end
def test_team_flow_from_intake_to_delivery(tmp_path, monkeypatch):
    team = FakeTeam()
    p, _ = make(tmp_path, monkeypatch, team)
    rid = start(p)
    # 2: scope. The requester sees every requirement and picks
    assert p.store.run(rid)["status"] == "AWAITING_REQUESTER"
    a = p.flow.open_ask(rid)
    assert a["kind"] == "scope" and [o["id"] for o in a["options"]] == ["R-001", "R-002", "R-003", "R-004"]
    with pytest.raises(FlowError):
        p.flow.answer(rid, a["id"], ["R-009"], "", "priya")
    p.flow.answer_text(rid, "Please do 1, 2 and 3 now.\n\n> earlier text", "email:priya@acme.com")
    assert p.settings(rid)["scope"]["selected"] == ["R-001", "R-002", "R-003"] and p.settings(rid)["scope"]["parked"] == ["R-004"]
    assert [r.key for r in p.store.get(rid, "requirements", RequirementSet).analysis.requirements] == ["R-001", "R-002", "R-003"]
    # 2: project. Two close matches from the memory agent: POA asks instead of guessing
    p.advance(rid)
    a = p.flow.open_ask(rid)
    assert a["kind"] == "project" and a["options"][0]["id"] == "leave-portal" and a["options"][-1]["id"] == "new"
    p.flow.answer(rid, a["id"], ["leave-portal"], "", "priya")
    assert p.store.run(rid)["project_id"] == "leave-portal" and p.settings(rid)["project_confirmed"]["product_owner"] == "anita"
    # 3: memory. R-002 already exists: POA asks whether to change it anyway
    p.advance(rid)
    mem = next(w for w in team.sent if w["stage"] == "MEMORY_CHECK")
    assert [f["key"] for f in mem["payload"]["features"]] == ["R-001", "R-002", "R-003"] and mem["payload"]["repos"] == ["leave-api"]
    a = p.flow.open_ask(rid)
    assert a["kind"] == "existing" and [o["id"] for o in a["options"]] == ["R-002"]
    p.flow.answer_text(rid, "keep them as they are", "priya")
    assert p.settings(rid)["scope"]["dropped"] == ["R-002"]
    # gap analysis sees the memory answer; then the plan
    p.advance(rid)
    gap_call = [c for c in p.store.llm_usage(rid) if c["purpose"].startswith("gap")]
    assert gap_call
    assert approve_if_needed(p, rid) == "HANDED_OFF"
    # 4: TDRF hand-off: plan, scope, priorities, requester and the product owner as fallback
    h = next(w for w in team.sent if w["type"] == "handoff")
    assert h["to"] == "tdrf" and h["stage"] == "PLANNED" and h["payload"]["requester"] == "priya@acme.com"
    assert h["payload"]["fallback_owner"] == "anita" and {t["key"] for t in h["payload"]["tasks"]} == {"T-01", "T-02", "T-03"}
    assert all(t["code_areas"] for t in h["payload"]["tasks"] if t["key"] != "T-01")
    assert p.settings(rid)["tdrf_id"] == "TDRF-00312" and p.settings(rid)["pipeline_stage"] == "TDRF_CREATED"
    # 5-8: the other agents report their stages to POA over HTTP
    client = TestClient(create_app(p, start_worker=False))
    seq = {"n": 100}

    def post(sender, stage, type_="handoff", task="", **payload):
        seq["n"] += 1
        return client.post("/api/flow/messages", json={"request_id": rid, "tdrf_id": "TDRF-00312", "from": sender, "to": "poa",
                                                       "type": type_, "stage": stage, "task_key": task, "seq": seq["n"],
                                                       "idempotency_key": f"{sender}-{stage}-{task}-{seq['n']}", "payload": payload})
    for sender, stage in (("architecture", "ARCH_DRAFTED"), ("architecture", "ARCH_APPROVED"), ("jira", "JIRA_CREATED"),
                          ("git", "BRANCHED"), ("coding", "CODED")):
        assert post(sender, stage).status_code == 200
    assert post("testing", "REWORK", task="LP-43").status_code == 200          # one rework loop: fine
    assert p.store.incidents_list(rid, "open") == []
    assert post("coding", "CODED").json()["accepted"]
    assert post("testing", "TESTED").status_code == 200
    status = client.get(f"/api/runs/{rid}/flow/status").json()
    assert "handoff" in status["answer"].lower()
    assert post("handoff", "DELIVERED", type_="result").status_code == 200
    assert p.store.run(rid)["status"] == "COMPLETED" and p.store.locks_of(rid) == []
    tl = client.get(f"/api/runs/{rid}/flow").json()
    assert tl["pipeline_stage"] == "DELIVERED" and len([m for m in tl["messages"] if m["direction"] == "in"]) >= 9


# ---------------------------------------------------------------------------- edge cases
def test_memory_agent_silent_then_fallback_and_plan_needs_a_person(tmp_path, monkeypatch):
    team = FakeTeam(memory="silent")
    p, clock = make(tmp_path, monkeypatch, team)
    rid = p.start("Leave", [INPUTS / "leave-enhancements-brd.md", INPUTS / "hr-sync-meeting.vtt"], [], None,
                  project_id="leave-portal", requester="priya", flow="team")
    p.advance(rid)
    p.clarify(rid, "Threshold is 5 working days.", "priya")
    p.advance(rid)
    p.flow.answer(rid, p.flow.open_ask(rid)["id"], ["R-001", "R-003"], "", "priya")
    p.advance(rid)                                              # project given with the request: no question
    assert p.store.run(rid)["status"] == "AWAITING_MEMORY"
    clock["t"] += 31 * 60
    p.flow.tick()                                               # timeout -> asked again
    assert p.store.run(rid)["status"] == "AWAITING_MEMORY" and p.settings(rid)["memory_request"]["attempt"] == 2
    clock["t"] += 31 * 60
    p.flow.tick()                                               # second timeout -> fallback
    s = p.settings(rid)
    assert s["memory_degraded"] and p.store.run(rid)["status"] == "MEMORY_CHECKED"
    assert any(i["kind"] == "TIMEOUT" and "own code scan" in i["action"] for i in p.store.incidents_list(rid))
    p.advance(rid)
    plan = p.store.get(rid, "plan", __import__("poa.contracts", fromlist=["Plan"]).Plan)
    assert any("memory agent did not answer" in r for r in plan.approval_reasons)
    assert p.store.run(rid)["status"] in ("AWAITING_PLAN_APPROVAL", "PLAN_INVALID")


def test_requester_reminded_then_escalated_and_answer_closes_it(tmp_path, monkeypatch):
    p, clock = make(tmp_path, monkeypatch, FakeTeam())
    rid = start(p)
    clock["t"] += 25 * 3600
    p.flow.tick()
    assert any("reminder" in e["reason"] for e in p.store.events(rid))
    clock["t"] += 48 * 3600
    p.flow.tick()
    inc = next(i for i in p.store.incidents_list(rid) if i["kind"] == "HUMAN_WAIT")
    assert "escalated to anita" not in inc["action"]            # project not known yet: the team lead is told
    p.flow.answer_text(rid, "all", "priya")
    assert all(i["status"] == "resolved" for i in p.store.incidents_list(rid) if i["kind"] == "HUMAN_WAIT")
    assert p.settings(rid)["scope"]["selected"] == ["R-001", "R-002", "R-003", "R-004"]


def test_choosing_nothing_cancels_and_unreadable_reply_asks_again(tmp_path, monkeypatch):
    p, _ = make(tmp_path, monkeypatch, FakeTeam())
    rid = start(p)
    assert p.flow.answer_text(rid, "hmm, let me think about it", "priya") is None
    assert p.store.run(rid)["status"] == "AWAITING_REQUESTER"
    p.flow.answer_text(rid, "none", "priya")
    assert p.store.run(rid)["status"] == "CANCELLED"


def test_outbox_retries_then_raises_and_not_connected_waits(tmp_path, monkeypatch):
    team = FakeTeam()
    agents = {"agents": {**AGENTS["agents"], "jira": {"url": ""}}}
    p, clock = make(tmp_path, monkeypatch, team, agents)
    rid = p.start("Leave", [INPUTS / "leave-enhancements-brd.md"], [], None, flow="team")
    team.fail["git"] = Delivery(False, error="HTTP 503: busy", status=503, temporary=True)
    p.flow.send(rid, "git", "command", "", {"action": "status"})
    for _ in range(6):
        p.flow.dispatch()
        clock["t"] += 3600
    m = [w for w in team.sent if w["to"] == "git"]
    # 5 attempts with backoff, then the resolver's one extra try an hour later; the same key every time
    assert len(m) == 6 and len({w["idempotency_key"] for w in m}) == 1
    assert any(i["kind"] == "DELIVERY_FAILED" for i in p.store.incidents_list(rid))
    # an agent that is not connected yet: queued, not failed
    p.flow.send(rid, "jira", "command", "", {"action": "status"})
    p.flow.dispatch()
    assert any(m["receiver"] == "jira" for m in p.store.msg_list(rid, status="pending", direction="out"))
    assert any(i["kind"] == "NOT_CONNECTED" for i in p.store.incidents_list(rid, "open"))
    monkeypatch.setenv("POA_TEAM_AGENTS", json.dumps(AGENTS))
    p.flow.reload()
    clock["t"] += 600
    p.flow.dispatch()
    assert not any(i["kind"] == "NOT_CONNECTED" for i in p.store.incidents_list(rid, "open"))


def test_inbound_duplicates_order_errors_loops_and_deadlock(tmp_path, monkeypatch):
    team = FakeTeam()
    p, _ = make(tmp_path, monkeypatch, team)
    rid = p.start("Leave", [INPUTS / "leave-enhancements-brd.md"], [], None, flow="team")
    p.flow._settings(rid, pipeline_stage="JIRA_CREATED")
    p.store.set_run_status(rid, "HANDED_OFF")
    msg = lambda sender, type_, stage="", seq=1, key=None, task="", **pl: {
        "request_id": rid, "from": sender, "to": "poa", "type": type_, "stage": stage, "seq": seq, "task_key": task,
        "idempotency_key": key or f"{sender}-{seq}-{stage}", "payload": pl}
    assert p.flow.receive(msg("git", "handoff", "BRANCHED", 5))["duplicate"] is False
    assert p.flow.receive(msg("git", "handoff", "BRANCHED", 5))["duplicate"] is True       # resent: dropped
    p.flow.receive(msg("git", "status", seq=3, key="late"))                                 # older seq: flagged
    kinds = lambda: {i["kind"] for i in p.store.incidents_list(rid)}
    assert "OUT_OF_ORDER" in kinds()
    p.flow.receive(msg("coding", "handoff", "TESTED", 1))                                   # wrong agent, skipped CODED
    assert {"WRONG_SENDER", "SKIPPED"} <= kinds()
    with pytest.raises(FlowError):
        p.flow.receive(msg("git", "status", seq=9), via="coding")                          # cannot speak for another agent
    with pytest.raises(FlowError):
        p.flow.receive(msg("git", "command", seq=10, action="cancel"))
    # an access error pauses the task and waits for a person; resolving it resumes the task
    p.flow.receive(msg("git", "error", seq=11, task="LP-44", code="403", message="permission denied creating branch"))
    inc = next(i for i in p.store.incidents_list(rid, "open") if i["kind"] == "AGENT_ERROR")
    assert "paused LP-44" in inc["action"]
    assert any(w["to"] == "git" and w["payload"]["action"] == "pause" and w["task_key"] == "LP-44" for w in team.sent)
    p.flow.resolver.resolve(inc["id"], "devops", "access granted")
    assert any(w["to"] == "git" and w["payload"]["action"] == "resume" for w in team.sent)
    # a temporary error: the agent is told to retry, nothing waits for a person
    p.flow.receive(msg("jira", "error", seq=1, task="LP-41", code="503", message="Jira timed out"))
    assert any(w["to"] == "jira" and w["payload"]["action"] == "retry" for w in team.sent)
    # rework loops beyond the limit stop for a person
    for n in range(3):
        p.flow.receive(msg("testing", "handoff", "REWORK", 20 + n, task="LP-43"))
    assert any(i["kind"] == "LOOP" for i in p.store.incidents_list(rid, "open"))
    # agents waiting on each other in a circle
    p.flow.receive(msg("architecture", "status", seq=30, waiting_on="jira"))
    p.flow.receive(msg("jira", "status", seq=31, waiting_on="architecture"))
    p.flow.tick()
    assert any(i["kind"] == "DEADLOCK" for i in p.store.incidents_list(rid, "open"))
    # an agent's question reaches the requester; the answer goes back to that agent
    p.flow.receive(msg("architecture", "question", seq=32, question="Is mobile in scope?", options=["yes", "no"]))
    a = p.flow.open_ask(rid, blocking_only=False)
    assert a["kind"] == "agent_question" and p.store.run(rid)["status"] == "HANDED_OFF"
    p.flow.answer(rid, a["id"], ["2"], "", "priya")
    assert any(w["to"] == "architecture" and w["type"] == "answer" and w["payload"]["answer"] == "no" for w in team.sent)
    # cancelling tells every agent that heard about the request
    p.store.set_run_status(rid, "CANCELLED", reason="test")
    p.flow.tick()
    cancels = {w["to"] for w in team.sent if w["type"] == "command" and w["payload"]["action"] == "cancel"}
    assert {"git", "jira", "architecture", "coding"} <= cancels


def test_no_owner_raises_assignment_and_shared_code_waits(tmp_path, monkeypatch):
    team = FakeTeam(exists=())
    p, _ = make(tmp_path, monkeypatch, team)

    def to_handoff(requester, project):
        rid = p.start("Leave", [INPUTS / "leave-enhancements-brd.md", INPUTS / "hr-sync-meeting.vtt"], [], None,
                      project_id=project, requester=requester, flow="team")
        p.advance(rid)
        p.clarify(rid, "Threshold is 5 working days.", "priya")
        p.advance(rid)
        p.flow.answer(rid, p.flow.open_ask(rid)["id"], ["R-001", "R-003"], "", "priya")
        p.advance(rid)
        approve_if_needed(p, rid)
        assert p.store.run(rid)["status"] == "HANDED_OFF"
        return rid
    first = to_handoff("priya", "leave-portal")
    second = to_handoff("", "payroll-x")                       # no requester, project not in the register
    assert any(i["kind"] == "ASSIGNMENT" for i in p.store.incidents_list(second))
    h = [w for w in team.sent if w["type"] == "handoff"][-1]
    blocked = [t for t in h["payload"]["tasks"] if t["blocked_by_requests"]]
    assert not blocked                                         # different project: different code areas
    third = to_handoff("priya", "leave-portal")
    h = [w for w in team.sent if w["type"] == "handoff"][-1]
    assert any(first in t["blocked_by_requests"] for t in h["payload"]["tasks"])           # waits for the first request
    assert third != first
    # the wait is visible on the request, and ends when the first request is cancelled: the code moves to the third
    assert p.flow.timeline(third)["blocked_by"] == [first]
    assert any(f"waits on {first}" in e["reason"] for e in p.store.events(third))
    held_before = set(p.store.locks_of(third))
    p.cancel_run(first, "priya", "no longer needed")
    assert p.flow.timeline(third)["blocked_by"] == []
    assert set(p.store.locks_of(third)) > held_before and not p.store.locks_of(first)
    told = [w for w in team.sent if w["type"] == "command" and w["payload"]["action"] == "unblocked"]
    assert told and told[-1]["request_id"] == third and told[-1]["payload"]["freed_by"] == [first]
    p.flow.tick()                                              # once: no repeat on later ticks
    assert len([w for w in team.sent if w["type"] == "command" and w["payload"]["action"] == "unblocked"]) == len(told)


def test_parse_choices_and_cycle_finder():
    a = {"options": [{"id": "R-001", "label": "Two-level approval"}, {"id": "R-002", "label": "Balance check"},
                     {"id": "R-003", "label": "Monthly CSV"}], "multi": True}
    assert parse_choices("all of them please", a) == ["R-001", "R-002", "R-003"]
    assert parse_choices("1 and 3", a) == ["R-001", "R-003"]
    assert parse_choices("R-002 only", a) == ["R-002"]
    assert parse_choices("the monthly csv one", a) == ["R-003"]
    assert parse_choices("no changes", a) == []
    assert parse_choices("maybe later?", a) is None
    assert find_cycle({"a": {"b"}, "b": {"c"}, "c": {"a"}}) == ["a", "b", "c", "a"]
    assert find_cycle({"a": {"b"}, "b": set()}) is None


def test_flow_api_auth_and_requester_answers(tmp_path, monkeypatch):
    team = FakeTeam()
    p, _ = make(tmp_path, monkeypatch, team)
    monkeypatch.setenv("POA_DASHBOARD_USERS", "admin:admintoken")
    rid = start(p)
    client = TestClient(create_app(p, start_worker=False))
    admin = {"Authorization": "Bearer admintoken"}
    git = client.post("/api/agent-tokens", json={"name": "git", "scopes": ["flow"]}, headers=admin).json()["token"]
    body = {"request_id": rid, "from": "jira", "to": "poa", "type": "status", "seq": 1, "payload": {}}
    assert client.post("/api/flow/messages", json=body).status_code == 401
    assert client.post("/api/flow/messages", json=body, headers={"Authorization": f"Bearer {git}"}).status_code == 409
    assert client.post("/api/flow/messages", json={**body, "from": "git"}, headers={"Authorization": f"Bearer {git}"}).status_code == 200
    asks = client.get(f"/api/runs/{rid}/asks", headers=admin).json()
    r = client.post(f"/api/runs/{rid}/asks/{asks[0]['id']}/answer", json={"choices": ["R-001"]}, headers=admin)
    assert r.status_code == 200 and p.settings(rid)["scope"]["by"] == "admin"
    assert client.post(f"/api/runs/{rid}/asks/{asks[0]['id']}/answer", json={"choices": ["R-001"]}, headers=admin).status_code == 409
    assert client.get("/api/flow/agents", headers=admin).json()[0]["owner"] == "Nikhil Jaiswal"
    assert client.post("/api/inbound/flow/tick").status_code == 401


def test_dashboard_endpoints_for_questions_incidents_and_pipeline(tmp_path, monkeypatch):
    p, _ = make(tmp_path, monkeypatch, FakeTeam())
    rid = start(p)
    client = TestClient(create_app(p, start_worker=False))
    asks = client.get("/api/flow/asks").json()
    assert len(asks) == 1 and asks[0]["run_id"] == rid and asks[0]["title"] == "Leave changes" and asks[0]["kind"] == "scope"
    s = client.get("/api/flow/summary").json()
    assert s["team_runs"] == 1 and s["open_questions"] == 1 and s["by_status"] == {"AWAITING_REQUESTER": 1}
    assert s["runs"][0]["id"] == rid and len(s["agents"]) == 8
    ov = client.get("/api/overview").json()
    assert any(x["run_id"] == rid and x["status"] == "AWAITING_REQUESTER" for x in ov["pending"])
    client.post(f"/api/runs/{rid}/asks/{asks[0]['id']}/answer", json={"choices": ["R-001"]})
    still_open = [a["id"] for a in client.get("/api/flow/asks").json()]
    assert asks[0]["id"] not in still_open                                     # answered; the next question may follow
    assert any(a["id"] == asks[0]["id"] and a["answered"]["by"] for a in client.get("/api/flow/asks?status=all").json())
    r = client.post("/api/runs", data={"title": "From the form", "text": "Employees must be able to apply for half-day leave.",
                                       "flow": "team"})
    assert r.status_code == 200 and p.settings(r.json()["run_id"])["flow"] == "team"
    assert client.post("/api/runs", data={"title": "x", "text": "y", "flow": "sideways"}).status_code == 422
    page = client.get("/").text
    assert "/static/flow.js" in page and "/static/skin.js" in page
    for f in ("flow.js", "flow.css", "skin.js", "skin.css"):
        assert client.get(f"/static/{f}").status_code == 200


def test_serverless_monitor_runs_on_busy_requests_at_most_once_a_minute(tmp_path, monkeypatch):
    team = FakeTeam()
    p, _ = make(tmp_path, monkeypatch, team)
    monkeypatch.setenv("POA_SERVERLESS", "1")
    monkeypatch.setenv("CRON_SECRET", "cron-test")
    rid = p.start("Leave", [INPUTS / "leave-enhancements-brd.md"], [], None, flow="team")
    p.flow.send(rid, "git", "command", "", {"action": "status"})
    client = TestClient(create_app(p, start_worker=False))
    monkeypatch.setenv("POA_DASHBOARD_USERS", "admin:admintoken")
    client = TestClient(create_app(p, start_worker=False))
    admin = {"Authorization": "Bearer admintoken"}
    client.get("/api/flow/summary", headers=admin)                       # carries the monitor: the queued message goes out
    assert [w["to"] for w in team.sent] == ["git"]
    p.flow.send(rid, "jira", "command", "", {"action": "status"})
    client.get("/api/flow/summary", headers=admin)                       # within the minute: not again
    assert [w["to"] for w in team.sent] == ["git"]
    assert client.get("/api/inbound/flow/tick").status_code == 401        # the daily cron needs its secret
    assert client.get("/api/inbound/flow/tick", headers={"Authorization": "Bearer cron-test"}).status_code == 200
    assert [w["to"] for w in team.sent] == ["git", "jira"]


def test_cancelling_settles_at_once_and_queued_work_is_never_sent(tmp_path, monkeypatch):
    """Found in the live test of 5 Dec 2026: cancelling left the code locks, the queued hand-off and its incident."""
    agents = {"agents": {**AGENTS["agents"], "tdrf": {"url": ""}}}           # the TDRF agent is not connected yet
    team = FakeTeam(exists=())
    p, clock = make(tmp_path, monkeypatch, team, agents)
    rid = start(p)
    p.flow.answer(rid, p.flow.open_ask(rid)["id"], ["R-001", "R-003"], "", "priya")
    p.advance(rid)
    p.flow.answer(rid, p.flow.open_ask(rid)["id"], ["leave-portal"], "", "priya")
    p.advance(rid)
    assert approve_if_needed(p, rid) == "HANDED_OFF"
    queued = [m for m in p.store.msg_list(rid, direction="out") if m["receiver"] == "tdrf"]
    assert queued and queued[0]["status"] == "pending"
    assert any(i["kind"] == "NOT_CONNECTED" for i in p.store.incidents_list(rid, "open"))
    p.cancel_run(rid, "priya", "not needed any more")
    assert [m["status"] for m in p.store.msg_list(rid, direction="out") if m["receiver"] == "tdrf"] == ["cancelled"]
    assert p.store.locks_of(rid) == [] and p.store.incidents_list(rid, "open") == []
    assert p.flow.resolver.status_answer(rid)["answer"].startswith("Cancelled")
    monkeypatch.setenv("POA_TEAM_AGENTS", json.dumps(AGENTS))                 # the TDRF agent connects later
    clock["t"] += 3600
    p.flow.tick()
    assert not any(w["to"] == "tdrf" for w in team.sent)                       # the cancelled hand-off never goes out



def test_a_request_cancelled_before_the_clean_up_existed_is_tidied_on_the_next_tick(tmp_path, monkeypatch):
    """Found on live 8 Dec 2026: RUN-9382AD was cancelled on 5 Dec, before cancelling cleaned up. It was marked as settled,
    so its queued hand-off and its 'not connected' problem stayed open for ever."""
    agents = {"agents": {**AGENTS["agents"], "tdrf": {"url": ""}}}
    team = FakeTeam(exists=())
    p, clock = make(tmp_path, monkeypatch, team, agents)
    rid = start(p)
    p.flow.answer(rid, p.flow.open_ask(rid)["id"], ["R-001", "R-003"], "", "priya")
    p.advance(rid)
    p.flow.answer(rid, p.flow.open_ask(rid)["id"], ["leave-portal"], "", "priya")
    p.advance(rid)
    assert approve_if_needed(p, rid) == "HANDED_OFF"
    p.store.set_run_status(rid, "CANCELLED", actor="priya", reason="old-style cancel")     # what the old code left
    p.flow._settings(rid, cancel_broadcast=True)
    assert p.store.incidents_list(rid, "open") and p.store.locks_of(rid)
    p.flow.tick()
    assert [m["status"] for m in p.store.msg_list(rid, direction="out") if m["receiver"] == "tdrf"] == ["cancelled"]
    assert p.store.incidents_list(rid, "open") == [] and p.store.locks_of(rid) == []
    cancels = [w for w in team.sent if w["type"] == "command" and w["payload"]["action"] == "cancel"]
    p.flow.tick()                                                                   # nothing left: nothing repeats
    assert len([w for w in team.sent if w["type"] == "command" and w["payload"]["action"] == "cancel"]) == len(cancels)

def test_code_areas_are_real_code_and_routes_meet_on_their_resource():
    """Found in the live test of 8 Dec 2026: two requests for the same feature never met, because the planner guessed
    file paths (no code index) and the memory agent named different routes of the same resource."""
    from poa.flow.engine import code_area
    assert code_area("POST /api/mentors/request_mentorship") == code_area("GET /api/mentors/dashboard") == "route:mentors"
    assert code_area("GET /api/v1/notifications/{notification_id}") == "route:notifications"
    assert code_area("src/leave/service.py:40") == "src/leave/service.py"
    assert code_area("/") == "" and code_area("") == ""
