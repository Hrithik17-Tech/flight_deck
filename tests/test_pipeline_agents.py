"""Sub-agents for the rest of the TDRF pipeline: DPDP guard, requirement quality, fence check, Mochi request cards,
and the handoffs to the Architecture Agent, Jira/Build Agent, Coding agent (context.md) and Flight Control."""
from __future__ import annotations

import json

from fastapi.testclient import TestClient

from conftest import DEMO, INPUTS
from poa.skills import dpdp, fence, quality
from poa.skills.redact import find


# ------------------------------------------------------------------ DPDP guard
def test_dpdp_guard_follows_the_tdrf_review():
    employees = dpdp.assess_texts([("S1", "HR approves leave and sees the employee name and salary band")])
    assert "employee" in employees["subjects"] and not [f for f in dpdp.findings(employees) if f["gate"]]
    assert dpdp.lawful_basis(employees)[0]["basis"] == "s.7(i) employment"            # no consent record needed
    students = dpdp.assess_texts([("S2", "Trainers record each learner's phone number and marks")])
    f = dpdp.findings(students)
    assert any(x["code"] == "DPDP_CONSENT" and x["gate"] for x in f)                   # consent question at Gate A
    kids = dpdp.assess_texts([("S3", "Students of class 8 upload photos; parental consent is collected at enrolment")])
    assert any(x["code"] == "DPDP_CHILDREN" and not x["gate"] for x in dpdp.findings(kids))   # consent mentioned
    rights = dpdp.assess_texts([("S4", "Please delete my data and my account from the learner portal")])
    r = [x for x in dpdp.findings(rights) if x["code"] == "DPDP_RIGHTS_REQUEST"]
    assert r and r[0]["severity"] == "ERROR" and "ESCALATE" in r[0]["message"]


def test_aadhaar_needs_a_valid_checksum(monkeypatch):
    assert dpdp.verhoeff_ok("2341 2341 2346") and not dpdp.verhoeff_ok("2341 2341 2341")
    kinds = lambda t: {f["type"] for f in find(t)}
    assert "AADHAAR" in kinds("Aadhaar 2341 2341 2346") and "AADHAAR" not in kinds("order 2341 2341 2341")
    monkeypatch.setenv("POA_DPDP_MODE", "redact")                                     # PII redacted at intake
    from poa.skills.redact import redact
    assert redact("call +91 98765 43210")[0] == "call [REDACTED:PHONE]"


def test_dpdp_question_blocks_gate_a_until_answered(tmp_path):
    from test_execution import make
    from poa.contracts import RequirementSet
    p, _ = make(tmp_path)
    rid = p.start("learners", [INPUTS / "leave-enhancements-brd.md"],
                  ["Trainers record each learner's phone number and exam marks in the portal."], None)
    p.advance(rid)
    reqs = p.store.get(rid, "requirements", RequirementSet)
    assert any(r.startswith("DPDP_CONSENT") for r in reqs.clarification_reasons)
    assert p._latest_dict(rid, "dpdp")["subjects"].get("student_or_parent")
    p.clarify(rid, "Consent: learners give consent for their phone number and marks at enrolment; covered by "
                   "the enrolment consent form.", "priya")
    p.advance(rid)
    reqs = p.store.get(rid, "requirements", RequirementSet)
    assert not any(r.startswith("DPDP_CONSENT") for r in reqs.clarification_reasons)


# ------------------------------------------------------------------ quality and fence
def test_requirement_quality_flags_what_the_next_agent_would_have_to_guess():
    from poa.contracts import RequirementAnalysis
    from conftest import analysis_response
    a = RequirementAnalysis.model_validate(analysis_response(clarified=True))
    r = a.requirements[0].model_copy(update={"description": "The portal must be fast and user-friendly.",
                                             "type": "NON_FUNCTIONAL", "acceptance_criteria": []})
    res = quality.check(r)
    codes = {f["code"] for f in res["findings"]}
    assert {"VAGUE_TERM", "NOT_MEASURABLE", "NO_CRITERIA"} <= codes and res["score"] < 60
    assert all(f["question"].startswith(r.key) for f in res["findings"])
    assert quality.check_all(a)["average_score"] is not None


def test_fence_check_uses_the_project_catalog_in_any_naming_style():
    from poa.intel.scanner import scan_project
    _, index = scan_project(DEMO)
    cat = fence.catalog_from_index(index)
    ok = fence.check([("R-1", "Read the leave_requests table and its approver_id column")], cat)
    assert ok["status"] == "PASS" and "leave_requests" in ok["known"]
    bad = fence.check([("T-2", "ALTER TABLE LeaveRequests ADD COLUMN snooze_until for the reminder table")], cat)
    assert bad["status"] == "NEEDS_ARCHITECT" and {f["code"] for f in bad["findings"]} == {"SCHEMA_CHANGE", "UNKNOWN_DB_OBJECT"}
    assert fence.check([("x", "the users table")], {})["status"] == "NO_CATALOG"


# ------------------------------------------------------------------ Mochi request cards
def test_mochi_card_questions_go_to_gate_a(tmp_path):
    from test_execution import make
    from poa.contracts import RequirementSet
    from poa.server import create_app
    p, _ = make(tmp_path)
    client = TestClient(create_app(p, start_worker=False))
    card = {"title": "Leave app like this", "goal": "Employees apply for leave from a phone",
            "summary": "The screenshot shows a leave form with dates and a reason field.",
            "key_points": ["Employees must see their remaining balance before applying."],
            "open_questions": ["Do half days need a morning or afternoon choice?"]}
    rid = client.post("/api/intake", json={"source": "mochi", "title": "Mochi card", "data": card}).json()["run_id"]
    from poa.pipeline import SourceSet
    doc = p.store.get(rid, "sources", SourceSet).documents[0]
    assert doc.metadata["parser"] == "mochi-card-parser" and json.loads(doc.metadata["open_questions"])
    p.advance(rid)
    reasons = p.store.get(rid, "requirements", RequirementSet).clarification_reasons
    assert any("half days need a morning or afternoon" in r and "asked by the requester" in r for r in reasons)


# ------------------------------------------------------------------ handoffs
def test_handoffs_for_every_downstream_agent(tmp_path, monkeypatch):
    from test_execution import make, to_contracts
    from poa.server import create_app
    monkeypatch.setenv("POA_DASHBOARD_USERS", "admin:adm1n-token")
    monkeypatch.setenv("POA_AGENT_TOKEN", "ag3nt-token")
    p, _ = make(tmp_path)
    rid = to_contracts(p)
    client = TestClient(create_app(p, start_worker=False))
    agent = {"Authorization": "Bearer ag3nt-token", "X-POA-Agent": "flight-control"}
    assert client.get(f"/api/runs/{rid}/handoff").status_code == 401
    env = client.get(f"/api/runs/{rid}/handoff", headers=agent).json()
    assert env["schema"] == "poa.handoff/v1" and env["status"] == "CONTRACTS_ISSUED"
    assert [g["status"] for g in env["gates"]] == ["PASSED", "PASSED", "PASSED"]
    assert env["tasks"] and env["tasks"][0]["score"] >= env["tasks"][-1]["score"]       # priority order
    assert set(env["artifacts"]["context_packs"]) == {t["key"] for t in p.store.tasks(rid)}

    brief = client.get(f"/api/runs/{rid}/handoff/architecture.md", headers=agent).text
    assert "[stated]" in brief and "Hints for the decision catalogue" in brief and "F DPDP" in brief
    assert "Existing system" in brief and "Decisions already made by people" in brief

    tickets = client.get(f"/api/runs/{rid}/handoff/jira.json", headers=agent).json()
    assert len(tickets) == len(p.store.tasks(rid))
    t1 = next(t for t in tickets if t["poa"]["task_key"] == "T-01")
    assert t1["fields"]["summary"].startswith("[T-01]") and t1["fields"]["priority"]["name"] in ("Highest", "High", "Medium")
    assert t1["poa"]["target"]["base_branch"] == "dev" and t1["poa"]["target"]["branch"].startswith("agent/")
    assert "h3. Acceptance criteria" in t1["fields"]["description"]

    pack = client.get(f"/api/runs/{rid}/handoff/context/T-02.md", headers=agent).text
    for section in ("# graph:", "Spec", "Edit", "Tables", "Keep green", "Acceptance criteria", "Fence", "Rules"):
        assert section in pack
    rb = client.get(f"/api/runs/{rid}/handoff/readback.md", headers=agent).text
    assert "| Requirement | Decided by |" in rb and "R-001" in rb
    assert client.get(f"/api/runs/{rid}/handoff/context/T-99.md", headers=agent).status_code == 409


def test_knowledge_graph_lookup_uses_the_gateway_or_says_it_fell_back(tmp_path, monkeypatch):
    from test_execution import make, to_contracts
    from poa.skills import kg
    p, _ = make(tmp_path)
    rid = to_contracts(p)
    out = p.hub.invoke("kg-lookup", {"tool": "who_writes", "name": "LeaveRequests", "run_id": rid})
    assert out["source"].startswith("POA project scan") and "hint" in out["note"]
    monkeypatch.setenv("POA_KG_GATEWAY_URL", "https://kg.example/mcp")
    seen = {}
    monkeypatch.setattr(kg, "call", lambda tool, args: seen.update(tool=tool, args=args) or {"writers": ["ActivityImportJob"]})
    out = p.hub.invoke("kg-lookup", {"tool": "who_writes", "name": "lead_activities.due_at", "run_id": rid})
    assert out["source"] == "knowledge-graph gateway" and out["answer"] == {"writers": ["ActivityImportJob"]}
    assert seen["args"]["branch"] == "dev" and seen["args"]["name"] == "lead_activities.due_at"
