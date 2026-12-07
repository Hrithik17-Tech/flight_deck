"""POA <-> the Jira agent (Dhruv Patel), against a mock that follows JIRA-agent-API.md. Every ticket needs a person's
yes: POA relays each question to a person and never answers by itself."""
from __future__ import annotations

import json

import httpx
import pytest

from poa.flow.engine import FlowError
from test_architecture_agent import BASE as ARCH_BASE, KEY as ARCH_KEY, MockArchitecture
from test_team_flow import AGENTS, FakeTeam, approve_if_needed, make, start

JIRA = "https://jira.test"
JKEY = "jira-key-for-tests"
SITE = "https://demo.atlassian.net"


class MockJira:
    def __init__(self, tickets=("Epic", "Story: leave form", "Task: NFR targets"), known_sessions=("s0001",), fail_message=None,
                 structured=False, ask_project_first=False):
        self.chats, self.tickets, self.known, self.fail_message = {}, list(tickets), set(known_sessions), fail_message
        self.structured, self.ask_project_first = structured, ask_project_first   # waiting_for / ticket_preview
        self.starts, self.messages, self.n = [], [], 0

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.headers.get("authorization") != f"Bearer {JKEY}":
            return httpx.Response(401, json={"detail": "missing or wrong API key"})
        path = request.url.path
        if request.method == "POST" and path == "/api/sessions":
            body = json.loads(request.content)
            self.starts.append(body)
            if not any(body.get(k) for k in ("architecture_session", "handoff", "message")):
                return httpx.Response(422, json={"detail": "nothing to start from"})
            if body.get("architecture_session") and body["architecture_session"] not in self.known:
                return httpx.Response(404, json={"detail": "architecture session unknown or not finished"})
            key = (body.get("architecture_session") or body.get("message", "")[:20], body.get("project_key"))
            if key in self.chats:
                return httpx.Response(200, json={**self.view(self.chats[key]), "existing": True})
            chat = {"id": f"c{len(self.chats) + 1}", "key": key, "i": 0, "created": [], "project": body.get("project_key") or "KAN",
                    "transcript": [{"role": "user", "text": "Architecture hand-off"},
                                   {"role": "agent", "text": self.ask_text(0)}]}
            self.chats[key] = chat
            return httpx.Response(200, json=self.view(chat))
        chat = next((c for c in self.chats.values() if path.startswith(f"/api/sessions/{c['id']}")), None)
        if chat is None:
            return httpx.Response(404, json={"detail": "unknown chat"})
        if request.method == "POST" and path.endswith("/message"):
            if self.fail_message:
                return httpx.Response(self.fail_message, json={"detail": "Jira failed"})
            text = json.loads(request.content)["text"]
            self.messages.append(text)
            self.answer(chat, text)
            return httpx.Response(200, json=self.view(chat))
        return httpx.Response(200, json=self.view(chat))

    def ask_text(self, i):
        return (f"No duplicates found. Ticket {i + 1} of {len(self.tickets)}: {self.tickets[i]}. Shall I create it? (yes/no)"
                if i < len(self.tickets) else "")

    def answer(self, chat, text):
        chat["transcript"].append({"role": "user", "text": text})
        if chat.pop("need_project", False):                  # the answer names the project: no ticket is decided
            chat["project"] = text.strip() or chat["project"]
            chat["transcript"].append({"role": "agent", "text": self.ask_text(chat["i"])})
            return
        if text.lower().startswith("yes"):
            self.n += 1
            chat["created"].append({"key": f"{chat['project']}-{self.n}", "summary": self.tickets[chat["i"]], "project": chat["project"]})
        chat["i"] += 1
        nxt = self.ask_text(chat["i"])
        chat["transcript"].append({"role": "agent", "text": nxt or f"All done: created {', '.join(c['key'] for c in chat['created'])}."})

    def view(self, chat):
        v = {"id": chat["id"], "title": "Leave portal -> Jira", "created_at": "t", "updated_at": f"u{len(chat['transcript'])}",
             "source": {"architecture_session": chat["key"][0], "project_key": chat["key"][1], "tickets": len(self.tickets)},
             "transcript": chat["transcript"], "created": chat["created"], "usage": {}}
        if self.structured:
            if chat.get("need_project"):
                v.update(waiting_for="project", ticket_preview=None)
            elif chat["i"] < len(self.tickets):
                v.update(waiting_for="confirmation", ticket_preview={"project_key": chat["project"], "issue_type": "Story",
                                                                     "summary": self.tickets[chat["i"]]})
            else:
                v.update(waiting_for=None, ticket_preview=None)
        return v


def setup(tmp_path, monkeypatch, jira: MockJira, arch: MockArchitecture | None = None):
    agents = {"agents": {**AGENTS["agents"],
                         "architecture": {"url": ARCH_BASE, "protocol": "architecture-api", "token_env": "ARCH_AGENT_API_KEY"},
                         "jira": {"url": JIRA, "protocol": "jira-api", "token_env": "JIRA_AGENT_API_KEY", "site": SITE}}}
    monkeypatch.setenv("ARCH_AGENT_API_KEY", ARCH_KEY)
    monkeypatch.setenv("JIRA_AGENT_API_KEY", JKEY)
    team = FakeTeam(exists=())
    p, clock = make(tmp_path, monkeypatch, team, agents)
    p.flow.arch_http = httpx.Client(transport=httpx.MockTransport(arch or MockArchitecture(gate="approved")))
    p.flow.jira_http = httpx.Client(transport=httpx.MockTransport(jira))
    return p, clock, team


def to_jira(p, clock):
    rid = start(p)
    p.flow.answer(rid, p.flow.open_ask(rid)["id"], ["R-001", "R-003"], "", "priya")
    p.advance(rid)
    p.flow.answer(rid, p.flow.open_ask(rid)["id"], ["leave-portal"], "", "priya")
    p.advance(rid)
    assert approve_if_needed(p, rid) == "HANDED_OFF"
    for _ in range(3):                                       # the architecture run completes and is approved by its gate
        clock["t"] += 50
        p.flow.tick()
    assert p.settings(rid)["pipeline_stage"] == "ARCH_APPROVED"
    return rid


def jira_ask(p, rid):
    a = p.flow.open_ask(rid, blocking_only=False)
    assert a and a["kind"] == "jira_confirm"
    return a


def test_every_ticket_is_confirmed_by_a_person_then_handed_to_git(tmp_path, monkeypatch):
    jira = MockJira()
    p, clock, team = setup(tmp_path, monkeypatch, jira)
    rid = to_jira(p, clock)
    assert jira.starts == [{"architecture_session": "s0001", "project_key": "LP", "poa_session": rid}]   # fetches the hand-off itself
    a = jira_ask(p, rid)
    assert a["meta"]["for"] == "anita" and "Ticket 1 of 3" in a["question"]          # the product owner decides
    for _ in range(4):                                       # nobody answers: POA never says yes by itself
        clock["t"] += 70
        p.flow.tick()
    assert jira.messages == [] and not any(i["kind"] == "STALLED" for i in p.store.incidents_list(rid))
    p.flow.answer(rid, a["id"], ["yes"], "", "anita")
    assert jira.messages == ["yes"] and p.settings(rid)["jira"]["created"][0]["url"] == f"{SITE}/browse/LP-1"
    p.flow.answer(rid, jira_ask(p, rid)["id"], ["no"], "", "anita")
    p.flow.answer(rid, jira_ask(p, rid)["id"], [], "yes, but priority High", "anita")
    assert jira.messages == ["yes", "no", "yes, but priority High"]
    s = p.settings(rid)
    assert s["pipeline_stage"] == "JIRA_CREATED" and [c["key"] for c in s["jira"]["created"]] == ["LP-1", "LP-2"]
    git = [w for w in team.sent if w["to"] == "git" and w["stage"] == "JIRA_CREATED"]
    assert len(git) == 1 and [t["key"] for t in git[0]["payload"]["tickets"]] == ["LP-1", "LP-2"]
    assert p.flow.open_ask(rid, blocking_only=False) is None


def test_answers_given_in_the_jira_agents_own_screen_are_picked_up(tmp_path, monkeypatch):
    jira = MockJira()
    p, clock, team = setup(tmp_path, monkeypatch, jira)
    rid = to_jira(p, clock)
    first = jira_ask(p, rid)
    jira.answer(next(iter(jira.chats.values())), "yes")                              # someone answers in Dhruv's UI
    clock["t"] += 70
    p.flow.tick()
    old = next(x for x in p.flow.asks(rid) if x["id"] == first["id"])
    assert old["answered"]["by"] == "the Jira agent's own screen"
    assert "Ticket 2 of 3" in jira_ask(p, rid)["question"]
    assert jira.messages == []                                                       # POA sent nothing itself


def test_a_failed_answer_is_not_resent_and_the_person_answers_again(tmp_path, monkeypatch):
    jira = MockJira()
    p, clock, team = setup(tmp_path, monkeypatch, jira)
    rid = to_jira(p, clock)
    a = jira_ask(p, rid)
    jira.fail_message = 502
    with pytest.raises(FlowError, match="answer again"):
        p.flow.answer(rid, a["id"], ["yes"], "", "anita")
    assert jira_ask(p, rid)["id"] == a["id"]                                         # the same question is open again
    for _ in range(3):
        clock["t"] += 3600
        p.flow.tick()
    assert jira.messages == []                                                       # never retried automatically
    jira.fail_message = None
    p.flow.answer(rid, a["id"], ["yes"], "", "anita")
    assert jira.messages == ["yes"]


def test_start_without_architecture_session_and_wrong_key(tmp_path, monkeypatch):
    from poa.flow.jira_agent import JiraAgentAPI, start_message
    from poa.flow.config import TeamAgent
    jira = MockJira()
    monkeypatch.setenv("JIRA_AGENT_API_KEY", JKEY)
    api = JiraAgentAPI(TeamAgent("jira", "Jira agent", url=JIRA, token_env="JIRA_AGENT_API_KEY", protocol="jira-api", site=SITE),
                       httpx.Client(transport=httpx.MockTransport(jira)))
    payload = {"tdrf_id": "TDRF-1", "project": {"project": "leave-portal", "jira_key": "LP"},
               "requirements": [{"key": "R-001", "title": "Half-day leave", "priority": "MUST"}], "architecture": {}}
    d = api.send({"request_id": "RUN-1", "type": "handoff", "stage": "ARCH_APPROVED", "payload": payload, "message_id": "m1"})
    assert d.ok and "message" in jira.starts[0] and "R-001" in jira.starts[0]["message"] and jira.starts[0]["project_key"] == "LP"
    assert d.replies[0]["payload"]["asking"] is True
    monkeypatch.setenv("JIRA_AGENT_API_KEY", "wrong")
    d = api.send({"request_id": "RUN-1", "type": "handoff", "stage": "ARCH_APPROVED", "payload": payload, "message_id": "m2"})
    assert not d.ok and d.status == 401 and not d.temporary
    assert "Half-day leave" in start_message(payload)


def test_structured_state_project_question_card_and_push(tmp_path, monkeypatch):
    """Jira-agent answers of 5 Dec 2026: waiting_for / ticket_preview instead of reading the text, and a push per turn."""
    jira = MockJira(structured=True)
    p, clock, team = setup(tmp_path, monkeypatch, jira)
    rid = to_jira(p, clock)
    a = jira_ask(p, rid)
    assert a["meta"]["waiting_for"] == "confirmation" and a["meta"]["ticket_preview"]["summary"] == "Epic"
    assert [o["id"] for o in a["options"]] == ["yes", "no"]
    # the agent asks which project (no yes/no): the person writes it
    chat = next(iter(jira.chats.values()))
    chat["need_project"] = True
    chat["transcript"].append({"role": "agent", "text": "Which Jira project should these go to?"})
    out = p.flow.on_jira_notification({"poa_session": rid, "jira_session": chat["id"], "waiting_for": "project", "reply": "?"})
    assert out["request_id"] == rid and p.settings(rid)["jira"]["notified"]
    q = jira_ask(p, rid)
    assert q["meta"]["waiting_for"] == "project" and q["options"] == []
    p.flow.answer(rid, q["id"], [], "LP", "anita")
    assert jira.messages[-1] == "LP"
    # after a push, the 60 s poll is no longer needed; finished comes from waiting_for: null, not from the text
    for _ in range(3):
        p.flow.answer(rid, jira_ask(p, rid)["id"], ["yes"], "", "anita")
    assert p.settings(rid)["pipeline_stage"] == "JIRA_CREATED"
    with pytest.raises(FlowError):
        p.flow.on_jira_notification({"jira_session": "unknown"})


def test_ticket_confirmer_is_set_per_project(tmp_path, monkeypatch):
    from test_team_flow import PROJECTS
    projects = json.loads(json.dumps(PROJECTS))
    projects["projects"]["leave-portal"]["jira_confirmer"] = "lead-lp"
    jira = MockJira()
    p, clock, team = setup(tmp_path, monkeypatch, jira)
    monkeypatch.setenv("POA_PROJECTS", json.dumps(projects))
    rid = to_jira(p, clock)
    assert jira_ask(p, rid)["meta"]["for"] == "lead-lp"


def test_jira_status_is_read_only_and_followed(tmp_path, monkeypatch):
    calls = []

    def site(request: httpx.Request) -> httpx.Response:
        calls.append(request.method)
        if request.method != "GET":
            return httpx.Response(405)
        jql = request.url.params["jql"]
        keys = jql[jql.index("(") + 1:jql.index(")")].split(",")
        state = site.state
        return httpx.Response(200, json={"issues": [
            {"key": k, "fields": {"summary": k, "updated": "t", "assignee": {"displayName": "Coding Agent"},
                                  "status": {"name": state.get(k, "To Do"),
                                             "statusCategory": {"key": "done" if state.get(k) == "Done" else "new"}}}}
            for k in keys]})
    site.state = {}
    jira = MockJira()
    p, clock, team = setup(tmp_path, monkeypatch, jira)
    monkeypatch.setenv("POA_JIRA_READ_URL", "https://site.test")
    monkeypatch.setenv("POA_JIRA_READ_EMAIL", "reader@test")
    monkeypatch.setenv("POA_JIRA_READ_TOKEN", "read-token")
    p.flow.jira_read_http = httpx.Client(transport=httpx.MockTransport(site))
    rid = to_jira(p, clock)
    for _ in range(3):
        p.flow.answer(rid, jira_ask(p, rid)["id"], ["yes"], "", "anita")
    assert p.flow.read_jira_statuses(only=rid, now_=True) == 1
    st = p.flow.timeline(rid)["jira"]["status"]
    assert {k: v["status"] for k, v in st.items()} == {"LP-1": "To Do", "LP-2": "To Do", "LP-3": "To Do"}
    site.state = {"LP-1": "Done"}
    clock["t"] += 16 * 60
    p.flow.tick()
    assert p.flow.timeline(rid)["jira"]["status"]["LP-1"]["status"] == "Done"
    assert any("LP-1: To Do -> Done" in e["reason"] and "1 of 3 done" in e["reason"] for e in p.store.events(rid))
    assert set(calls) == {"GET"}                                             # POA never writes to Jira
    assert p.settings(rid)["pipeline_stage"] == "JIRA_CREATED"               # and nothing in the pipeline moved
