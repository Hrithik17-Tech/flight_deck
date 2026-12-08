"""Deterministic core: state machine, DAG validation, routing, policy."""
import pytest

from poa.contracts import (AdapterSpec, AgentManifest, Level, PlanDraft, PlannedTask, RequirementAnalysis,
                           RequirementSet, Severity, TaskState, TaskType)
from poa.engine.states import IllegalTransition, check_transition
from poa.planning.dag import topological_waves, validate_plan
from poa.planning.registry import route
from poa.policy.engine import Policy, gate_a, most_restrictive, needs_approval, task_risk

from conftest import ROOT, analysis_response, plan_response, task


def test_legal_and_illegal_transitions():
    check_transition(TaskState.READY, TaskState.DISPATCHED)
    check_transition(TaskState.VERIFICATION_PENDING, TaskState.VERIFIED)
    with pytest.raises(IllegalTransition):
        check_transition(TaskState.RUNNING, TaskState.VERIFIED)      # completion is not verification
    with pytest.raises(IllegalTransition):
        check_transition(TaskState.CANCELLED, TaskState.READY)       # terminal
    with pytest.raises(IllegalTransition):
        check_transition(TaskState.AWAITING_APPROVAL, TaskState.DISPATCHED)


def _reqs() -> RequirementSet:
    return RequirementSet(run_id="R", version=1, based_on_version=None, source_document_ids=[],
                          analysis=RequirementAnalysis.model_validate(analysis_response(True)), issues=[],
                          clarification_needed=False, clarification_reasons=[])


def test_waves_and_cycles():
    waves, cyc = topological_waves({"A": [], "B": ["A"], "C": ["A"], "D": ["B", "C"]})
    assert waves == [["A"], ["B", "C"], ["D"]] and cyc == []
    _, cyc = topological_waves({"A": ["C"], "B": ["A"], "C": ["B"], "D": []})
    assert cyc == ["A", "B", "C"]


def test_validate_plan_ok_and_parallel_waves():
    draft = PlanDraft.model_validate(plan_response(None))
    waves, issues = validate_plan(draft, _reqs())
    assert waves == [["T-01", "T-03", "T-04", "T-05"], ["T-02"]]
    assert not [i for i in issues if i.severity == Severity.ERROR]
    from poa.contracts import Classification
    _, issues = validate_plan(draft, _reqs(), {"R-002": Classification.EXISTING})
    assert not [i for i in issues if i.severity == Severity.ERROR]        # T-05 (TESTING) proves the EXISTING claim
    raw = plan_response(None)
    raw["tasks"] = [t for t in raw["tasks"] if t["key"] != "T-05"]
    _, issues = validate_plan(PlanDraft.model_validate(raw), _reqs(), {"R-002": Classification.EXISTING})
    assert [i.code for i in issues if i.severity == Severity.ERROR] == ["EXISTING_NOT_PROVEN"]
    _, issues = validate_plan(PlanDraft.model_validate(raw), _reqs())
    assert [i.code for i in issues if i.severity == Severity.ERROR] == ["REQUIREMENT_NOT_COVERED"]


def test_validate_plan_catches_bad_references_and_cycles():
    raw = plan_response(None)
    raw["tasks"][0]["depends_on"] = ["T-02"]                          # T-01 <-> T-02 cycle
    raw["tasks"][2]["depends_on"] = ["T-99"]
    raw["tasks"][3]["acceptance_criteria"] = []
    raw["tasks"][3]["requirement_keys"] = ["R-404"]
    _, issues = validate_plan(PlanDraft.model_validate(raw), _reqs())
    codes = {i.code for i in issues}
    assert {"CYCLE", "UNKNOWN_DEPENDENCY", "NO_ACCEPTANCE_CRITERIA", "UNKNOWN_REQUIREMENT"} <= codes


def _agent(id_, caps, types, test_only=False, rel=0.7):
    return AgentManifest(id=id_, name=id_, description="", version="1", responsibilities=[], capabilities=caps,
                         supported_task_types=types, technologies=["Python"], adapter=AdapterSpec(type="handoff"),
                         reliability=rel, test_only=test_only)


def test_routing_prefers_real_agent_and_reports_missing_capability():
    t = PlannedTask.model_validate(task("T-1", "x", "BACKEND_DEVELOPMENT", ["R-1"], caps=("backend.python",)))
    standin = _agent("standin", ["*"], list(TaskType), test_only=True)
    real = _agent("py", ["backend"], [TaskType.BACKEND_DEVELOPMENT])
    assert route(t, [standin, real]).agent_id == "py"                 # prefix "backend" covers "backend.python"
    assert route(t, [standin]).agent_id == "standin"
    a = route(t, [_agent("ui", ["ui.react"], [TaskType.BACKEND_DEVELOPMENT])])
    assert a.agent_id is None and a.missing_capabilities == ["backend.python"]


def test_risk_floor_never_lowered_and_approval_modes():
    from poa.policy.engine import load_policy
    pol = load_policy(ROOT / "config" / "policy.toml")
    t = PlannedTask.model_validate(task("T-1", "Add column", "DATABASE_DEVELOPMENT", ["R-1"], risk="LOW"))
    assert task_risk(t, pol)[0] == Level.HIGH                          # type floor
    t2 = PlannedTask.model_validate(task("T-2", "Reset user password flow", "UI_DEVELOPMENT", ["R-1"], risk="LOW"))
    assert task_risk(t2, pol)[0] == Level.HIGH                         # keyword floor
    t3 = PlannedTask.model_validate(task("T-3", "Write docs", "DOCUMENTATION", ["R-1"], risk="MEDIUM"))
    assert task_risk(t3, pol)[0] == Level.MEDIUM                       # model rating kept when above floor
    assert needs_approval(Level.LOW, "approve_medium_up") is False
    assert needs_approval(Level.MEDIUM, "approve_high_up") is False
    assert needs_approval(Level.CRITICAL, "autonomous") is True
    assert most_restrictive("autonomous", "approve_all", None) == "approve_all"


def test_gate_a_blocks_on_contradiction_and_speculative_must():
    unclear = _reqs().model_copy(update={"analysis": RequirementAnalysis.model_validate(analysis_response(False))})
    reasons = gate_a(unclear, Policy())
    assert any("CON-1" in r for r in reasons)
    assert any("R-001" in r for r in reasons)                         # MUST requirement that is CONTRADICTED
    assert gate_a(_reqs(), Policy()) == []
    # a question the human already answered does not block again, but is reported
    sup = []
    answers = [("S4-001", "The final threshold for HR approval is more than 5 working days.")]
    assert not any("CON-1" in r for r in gate_a(unclear, Policy(), answers, sup))
    assert sup and "S4-001" in sup[0]
