"""Requester API v1: submit -> choose deliverables -> two-way questions/answers (clarification, design review) ->
structured outputs with UI images -> signed webhooks; plus fail-closed auth, tenancy, idempotency and SSRF."""
from __future__ import annotations

import hashlib
import hmac
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from poa.contracts import Decision
from poa.requesters import liaison
from poa.server import create_app

from test_design_flow import designer_output, make_design_pipeline

TOK_A, TOK_B = "a" * 24, "b" * 24
H_A, H_B = {"Authorization": f"Bearer {TOK_A}"}, {"Authorization": f"Bearer {TOK_B}"}
REQ = {"title": "Leave screens", "text": open(__file__.replace("test_requester_api.py", "../samples/inputs/leave-enhancements-brd.md"),
                                              encoding="utf-8").read()}


@pytest.fixture
def api(tmp_path, monkeypatch):
    monkeypatch.setenv("POA_SERVERLESS", "1")                     # kick() is a no-op: the test drives the pipeline
    monkeypatch.setenv("POA_API_CLIENTS", f"team-a:{TOK_A},team-b:{TOK_B}")
    monkeypatch.setattr("poa.requesters.clients.socket.getaddrinfo", lambda host, port: [(0, 0, 0, "", ("93.184.216.34", 0))])
    calls = []

    def designer(r):
        calls.append(r)
        return designer_output() if len(calls) == 1 else designer_output(level="COMPONENT", changes=["Compact table"])
    p, fake = make_design_pipeline(tmp_path, designer)
    fake.responders["liaison"] = lambda r: {"decision": "changes", "feedback": "Make the table more compact", "scope": "COMPONENT",
                                            "regions": ["table"], "agent_id": "", "confidence": 0.92, "follow_up": ""}
    hooks = []
    liaison.TRANSPORT = httpx.MockTransport(lambda req: hooks.append(req) or httpx.Response(204))
    yield p, TestClient(create_app(p, start_worker=False)), hooks
    liaison.TRANSPORT = None


def _answer(c, rid, qid, **kw):
    return c.post(f"/v1/requests/{rid}/answers", headers=H_A, json={"question_id": qid, **kw})


def _open(c, rid):
    return {q["kind"]: q for q in c.get(f"/v1/requests/{rid}/questions", headers=H_A).json()}


def test_requester_api_end_to_end(api):
    p, c, hooks = api
    r = c.post("/v1/requests", headers=H_A, json={**REQ, "callback_url": "https://hooks.team-a.example/poa", "external_ref": "JIRA-42"})
    assert r.status_code == 201, r.text
    rid = r.json()["request_id"]
    assert r.json()["needs_you"] and r.json()["open_questions"][0]["id"] == "Q-deliverables"

    # ---- deliverables in free text
    a = _answer(c, rid, "Q-deliverables", text="I need the plan, gap analysis and the UI images please")
    assert a.status_code == 200 and a.json()["accepted"], a.text
    assert set(c.get(f"/v1/requests/{rid}", headers=H_A).json()["deliverables"]) == {"summary", "plan", "gap_analysis", "ui_images"}

    # ---- Gate A clarification, answered with free text (becomes a CLARIFICATION source)
    p.advance(rid)
    qs = _open(c, rid)
    assert "clarification" in qs and qs["clarification"]["context"]["items"]
    a = _answer(c, rid, qs["clarification"]["id"], text="Threshold is 5 working days.")
    assert a.json()["accepted"] and "re-analysing" in a.json()["outcome"]
    assert _answer(c, rid, qs["clarification"]["id"], text="again").status_code == 409        # no double answers
    p.advance(rid)
    if p.store.run(rid)["status"] == "AWAITING_PLAN_APPROVAL":
        assert _answer(c, rid, _open(c, rid)["plan_approval"]["id"], answer={"decision": "approve"}).json()["accepted"]
    p.run_until_idle(rid)

    # ---- design review: free text read by the answer interpreter (model), then a structured approval
    q = _open(c, rid)["design_review"]
    assert q["id"] == "Q-design-T-01-v1" and q["context"]["preview_url"].endswith("/v1/requests/%s/designs/T-01/v1/preview" % rid)
    a = _answer(c, rid, q["id"], text="Looks ok but please make the table more compact")
    assert a.json()["accepted"] and a.json()["interpreted"]["decision"] == "changes", a.text
    p.run_until_idle(rid)
    q2 = _open(c, rid)["design_review"]
    assert q2["id"] == "Q-design-T-01-v2"
    assert _answer(c, rid, q2["id"], answer={"decision": "approve", "note": "ship it"}).json()["accepted"]
    assert p.store.task(f"{rid}:T-01")["state"] == "VERIFIED"
    assert ("design:T-01@v2", "api:team-a") in {(d.subject, d.actor.split(" ")[0]) for d in
                                                 p.store.get_all(rid, "decision", Decision)}

    # ---- outputs: only what was selected, structured, with image links that return PNGs
    out = c.get(f"/v1/requests/{rid}/outputs", headers=H_A).json()
    assert set(out) >= {"summary", "plan", "gap_analysis", "ui_images"} and "requirements" not in out
    assert out["plan"]["status"] == "ready" and out["plan"]["tasks"] and out["gap_analysis"]["findings"]
    img = out["ui_images"]["designs"][0]["versions"][-1]["images"][0]
    resp = c.get(img["url"].replace("http://testserver", ""), headers=H_A)
    assert resp.status_code in (200, 503)                                  # 503 only where no browser exists
    if resp.status_code == 200:
        assert resp.headers["content-type"] == "image/png" and resp.content[:8] == b"\x89PNG\r\n\x1a\n"
    pv = c.get(f"/v1/requests/{rid}/designs/T-01/v2/preview", headers=H_A)
    assert pv.status_code == 200 and "connect-src 'none'" in pv.headers["content-security-policy"]
    assert c.get(f"/v1/requests/{rid}/outputs?include=requirements,cost", headers=H_A).json()["requirements"]["status"] == "ready"

    # ---- the conversation log and signed webhooks
    msgs = c.get(f"/v1/requests/{rid}/messages", headers=H_A).json()
    assert {m["direction"] for m in msgs} == {"inbound", "outbound"} and any(m["type"] == "answer" for m in msgs)
    assert hooks, "no webhook was sent"
    key = hashlib.sha256(f"poa-webhook:{TOK_A}".encode()).digest()
    for h in hooks:
        sig = "sha256=" + hmac.new(key, h.headers["X-POA-Timestamp"].encode() + b"." + h.content, hashlib.sha256).hexdigest()
        assert hmac.compare_digest(sig, h.headers["X-POA-Signature"])
    events = {json.loads(h.content)["event"] for h in hooks}
    assert {"question.created", "request.status_changed", "notice.created"} <= events
    assert all(json.loads(h.content)["external_ref"] == "JIRA-42" for h in hooks)

    # ---- tenancy: another client sees nothing
    assert c.get(f"/v1/requests/{rid}", headers=H_B).status_code == 404
    assert c.get(f"/v1/requests/{rid}/outputs", headers=H_B).status_code == 404
    assert rid not in [x["request_id"] for x in c.get("/v1/requests", headers=H_B).json()]


def test_fail_closed_auth_idempotency_and_ssrf(api, monkeypatch):
    p, c, _ = api
    assert c.post("/v1/requests", json=REQ).status_code == 401
    assert c.post("/v1/requests", headers={"Authorization": "Bearer nope"}, json=REQ).status_code == 401
    r1 = c.post("/v1/requests", headers=H_A, json={**REQ, "idempotency_key": "k-1", "deliverables": ["plan"]})
    r2 = c.post("/v1/requests", headers=H_A, json={**REQ, "idempotency_key": "k-1", "deliverables": ["plan"]})
    assert r1.json()["request_id"] == r2.json()["request_id"] and r2.status_code == 200
    assert "Q-deliverables" not in [q["id"] for q in r1.json()["open_questions"]]          # chosen at submission
    monkeypatch.setattr("poa.requesters.clients.socket.getaddrinfo", lambda host, port: [(0, 0, 0, "", ("10.0.0.5", 0))])
    bad = c.post("/v1/requests", headers=H_A, json={**REQ, "callback_url": "https://internal.example/hook"})
    assert bad.status_code == 422 and "private" in bad.json()["detail"]
    assert c.post("/v1/requests", headers=H_A, json={**REQ, "callback_url": "http://x.example/h"}).status_code == 422
    rid = r1.json()["request_id"]
    unclear = _answer(c, rid, "Q-nope", text="?")
    assert unclear.status_code == 404
    monkeypatch.setenv("POA_API_CLIENTS", "")
    assert c.get("/v1/requests", headers=H_A).status_code == 503                           # never open when unconfigured


def test_requester_sees_why_a_request_is_stuck(api):
    """A failing model call (e.g. provider out of credits) must be visible to the requester, not a silent status."""
    p, c, hooks = api
    rid = c.post("/v1/requests", headers=H_A, json={**REQ, "deliverables": ["plan"],
                                                     "callback_url": "https://hooks.team-a.example/poa"}).json()["request_id"]
    p.store.put(rid, "run_error", {"message": "LLMTransient: Error code: 429 - insufficient_quota: You have no credits remaining"})
    v = c.get(f"/v1/requests/{rid}", headers=H_A).json()
    assert v["error"]["message"].startswith("LLMTransient") and "no credits" in v["error"]["hint"]
    notices = [m for m in c.get(f"/v1/requests/{rid}/messages", headers=H_A).json() if m["type"] == "notice"]
    assert len(notices) == 1 and notices[0]["body"]["hint"].startswith("The model provider account has no credits")
    c.get(f"/v1/requests/{rid}", headers=H_A)                                  # same error: no second notice
    assert len([m for m in c.get(f"/v1/requests/{rid}/messages", headers=H_A).json() if m["type"] == "notice"]) == 1
    p.store.put(rid, "run_error", {"message": ""})
    v = c.get(f"/v1/requests/{rid}", headers=H_A).json()
    assert v["error"] is None
    assert any("resolved" in m["body"].get("hint", "") for m in c.get(f"/v1/requests/{rid}/messages", headers=H_A).json())
    assert any(json.loads(h.content)["event"] == "notice.created" for h in hooks)


def test_dpdp_rights_request_is_never_sent_to_the_requester(api):
    """A data-subject rights request blocking Gate A goes to a person at POA: hidden from the requester, no override."""
    from poa.contracts import RequirementSet
    from poa.requesters.composer import open_questions
    p, c, _ = api
    rid = c.post("/v1/requests", headers=H_A, json={**REQ, "deliverables": ["plan"]}).json()["request_id"]
    p.advance(rid)
    assert p.store.run(rid)["status"] == "AWAITING_CLARIFICATION"
    rs = p.store.get(rid, "requirements", RequirementSet)
    rs.clarification_reasons = [*rs.clarification_reasons, "DPDP_RIGHTS_REQUEST: S2-001 asks to erase an employee's data"]
    p.store.put(rid, "requirements", rs)
    q = next(x for x in open_questions(p, rid) if x.kind.value == "clarification")
    assert q.options == ["answer"] and q.context["handled_by_poa"]
    assert not any("DPDP_RIGHTS_REQUEST" in r for r in q.context["blocking_reasons"])
    bad = _answer(c, rid, q.id, answer={"decision": "proceed_with_assumptions", "reason": "skip"})
    assert bad.status_code == 422 and p.store.run(rid)["status"] == "AWAITING_CLARIFICATION"
