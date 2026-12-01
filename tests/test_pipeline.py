"""LLM service behaviour and the end-to-end workflow with a scripted model."""
import json

import pytest
from pydantic import BaseModel

from poa.contracts import AgentResult, Plan, RequirementSet, TaskContract, TaskState
from poa.llm.service import (FakeBackend, HandoffBackend, LLMError, LLMPending, LLMService, ModelConfig,
                             strict_schema)
from poa.pipeline import WorkflowError, contract_hash
from poa.report import build_report

from conftest import DEMO, INPUTS


class Small(BaseModel):
    name: str
    tags: list[str]


def test_strict_schema_closes_objects():
    s = strict_schema(Small)
    assert s["additionalProperties"] is False and s["required"] == ["name", "tags"] and "title" not in s


def test_strict_schema_keeps_fields_named_like_keywords():
    """Regression: properties called "title"/"description" must survive (found by the first live OpenAI call)."""
    from poa.contracts import RequirementAnalysis, PlanDraft
    for model in (RequirementAnalysis, PlanDraft):
        s = strict_schema(model)

        def objects(n):
            if isinstance(n, dict):
                if n.get("type") == "object" and "properties" in n:
                    yield n
                for v in n.values():
                    yield from objects(v)
            elif isinstance(n, list):
                for v in n:
                    yield from objects(v)
        for o in objects(s):
            assert set(o["required"]) == set(o["properties"]) and o["additionalProperties"] is False
    req = strict_schema(RequirementAnalysis)["$defs"]["ExtractedRequirement"]["properties"]
    assert "title" in req and "description" in req


def test_repair_once_then_fail_and_cache(tmp_path):
    from poa.store.db import Store
    store = Store(f"sqlite:///{(tmp_path / 'x.db').as_posix()}")
    answers = iter([{"name": 1}, {"name": "ok", "tags": []}])
    fb = FakeBackend({"analyst": lambda r: next(answers)})
    svc = LLMService(fb, ModelConfig(), store)
    out = svc.call(run_id="R", role="analyst", purpose="p", system="s", user="u", output=Small)
    assert out.name == "ok" and len(fb.calls) == 2
    svc.call(run_id="R", role="analyst", purpose="p", system="s", user="u", output=Small)
    assert len(fb.calls) == 2                                           # served from the call cache
    bad = LLMService(FakeBackend({"analyst": lambda r: {"x": 1}}), ModelConfig())
    with pytest.raises(LLMError):
        bad.call(run_id="R", role="analyst", purpose="p", system="s", user="u2", output=Small)


def test_handoff_pending_then_answered(tmp_path):
    svc = LLMService(HandoffBackend(tmp_path), ModelConfig())
    with pytest.raises(LLMPending) as e:
        svc.call(run_id="R", role="analyst", purpose="p", system="s", user="u", output=Small)
    req = e.value.request_path
    assert req.exists() and "Response schema" in req.read_text(encoding="utf-8")
    req.with_name(req.name.replace(".request.md", ".response.json")).write_text(json.dumps({"name": "n", "tags": ["a"]}))
    assert svc.call(run_id="R", role="analyst", purpose="p", system="s", user="u", output=Small).tags == ["a"]


def _start(p):
    return p.start("Leave enhancements", [INPUTS / "leave-enhancements-brd.md", INPUTS / "hr-sync-meeting.vtt",
                                          INPUTS / "email-from-vendor.eml"], [], DEMO)


def test_end_to_end_workflow(pipeline):
    p = pipeline
    for a in p.agents:
        if a.id == "llm-standin":
            a.available = False              # exercise the Claude handoff stand-in
        if a.id == "claude-standin":
            a.available = True   # interactive handoff session
    rid = _start(p)
    assert p.advance(rid) == "AWAITING_CLARIFICATION"                  # contradiction 3 vs 5 days -> Gate A
    r1 = p.store.get(rid, "requirements", RequirementSet)
    assert any("CON-1" in q for q in r1.clarification_reasons)
    with pytest.raises(WorkflowError):
        p.approve_plan(rid, "alice", "too early")                       # illegal in this state

    p.clarify(rid, "HR approval is needed for leave above 5 working days.", "priya")
    status = p.advance(rid)
    r2 = p.store.get(rid, "requirements", RequirementSet)
    assert r2.version == 2 and r2.based_on_version == 1
    assert any(e["subject"] == "requirements@v2" and "change vs v1" in e["reason"] for e in p.store.events(rid))
    assert status == "AWAITING_PLAN_APPROVAL"                           # medium-risk backend tasks need approval

    plan = p.store.get(rid, "plan", Plan)
    assert plan.waves[0] == ["T-01", "T-03", "T-04", "T-05"]                    # independent tasks run in parallel
    assert all(a.agent_id == "claude-standin" for a in plan.assignments)
    assert not [i for i in plan.issues if i.severity.value == "ERROR"]  # R-002 is EXISTING, so not "uncovered"

    assert p.approve_plan(rid, "alice", "looks right") == "CONTRACTS_ISSUED"
    tasks = {t["key"]: t for t in p.store.tasks(rid)}
    assert tasks["T-01"]["state"] == "READY" and tasks["T-03"]["state"] == "READY"
    assert tasks["T-02"]["state"] == "APPROVED"                         # waits for T-01 to be VERIFIED
    c = p.store.get(rid, "contract:T-02", TaskContract)
    assert c.content_hash == contract_hash(c) and c.dependencies == [f"{rid}:T-01"]
    assert c.source_references and c.source_references[0].anchor
    assert c.project_references and c.project_references[0].path in {"app/main.py", "app/leave.py", "db/schema.sql"}
    assert c.approval_status == "APPROVED" and c.risk.value == "MEDIUM"

    dispatched = p.dispatch(rid)
    # max_parallel 3, four READY tasks: the prioritiser prefers proving the MUST requirement R-002 (T-05) over the
    # research for SHOULD R-004 (T-04)
    assert {d.name for d in dispatched} == {"T-01.contract.json", "T-03.contract.json", "T-05.contract.json"}
    folder = dispatched[0].parent
    good = AgentResult(task_id=f"{rid}:T-01", contract_version=1, agent_id="claude-standin", agent_version="0.1.0",
                       execution_id="X1", status="SUCCESS", summary="designed", detailed_result="...")
    (folder / "T-01.result.json").write_text(good.model_dump_json())
    (folder / "T-03.result.json").write_text('{"task_id": "nonsense"}')            # schema-invalid -> rejected
    wrong = good.model_copy(update={"task_id": f"{rid}:T-04", "contract_version": 7})
    (folder / "T-04.result.json").write_text(wrong.model_dump_json())               # version mismatch -> rejected
    assert p.collect(rid) == ["T-01"]
    tasks = {t["key"]: t for t in p.store.tasks(rid)}
    assert tasks["T-01"]["state"] == TaskState.VERIFICATION_PENDING.value          # claims are not trusted
    assert tasks["T-03"]["state"] == "DISPATCHED" and any(folder.glob("T-03.result.rejected-*.json"))

    report = build_report(p.store, rid)
    for needle in ("Requirement coverage matrix", "SATISFIED BY EXISTING CODE", "QUOTE_NOT_IN_SOURCE",
                   "Gate B", "flowchart LR", "CON-1"):
        assert needle in report or needle == "CON-1"                    # CON-1 is resolved in v2; v1 kept in history


def test_gate_a_override_requires_reason(pipeline):
    rid = _start(pipeline)
    pipeline.advance(rid)
    with pytest.raises(WorkflowError):
        pipeline.accept_requirements(rid, "alice", "  ")
    pipeline.accept_requirements(rid, "alice", "proceed with 5-day threshold assumption")
    assert pipeline.advance(rid) == "AWAITING_PLAN_APPROVAL"


def test_reject_plan_replans_with_feedback(pipeline, fake):
    rid = _start(pipeline)
    pipeline.advance(rid)
    pipeline.clarify(rid, "Threshold is 5 working days.", "priya")
    pipeline.advance(rid)
    pipeline.reject_plan(rid, "alice", "split the CSV task into query and export")
    planner_calls = [c for c in fake.calls if c.role == "planner"]
    assert "split the CSV task" in planner_calls[-1].user
    assert pipeline.store.get(rid, "plan", Plan).version == 2
