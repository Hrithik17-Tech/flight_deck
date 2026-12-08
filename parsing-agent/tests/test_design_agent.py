"""UI/UX Design Agent, phase P3: registry + routing, design policy, the plan rule that no UI is built before a design
exists, the design-resource catalog and the library-adoption rule."""
from __future__ import annotations

import json

import pytest

from poa.adapters import DesignAdapter, inbox
from poa.contracts import AgentResult, Plan, PlanDraft, PlannedTask, RequirementSet, ResultStatus, TaskType
from poa.design_resources import catalog_prompt, check_dependencies, classify, load_catalog, project_stacks
from poa.llm.service import FakeBackend, LLMService, ModelConfig
from poa.planning.design import design_plan_issues, most_restrictive_design, planner_design_rules, ui_tasks
from poa.planning.registry import load_registry, route
from poa.policy.engine import load_policy

from conftest import ROOT, analysis_response, plan_response, task


def _reqs(ui_keys=("R-001",)) -> RequirementSet:
    a = analysis_response(clarified=True)
    for r in a["requirements"]:
        if r["key"] in ui_keys:
            r["type"] = "UI"
    from poa.contracts import RequirementAnalysis
    return RequirementSet(run_id="RUN-X", version=1, based_on_version=None, source_document_ids=[],
                          analysis=RequirementAnalysis.model_validate(a), issues=[], clarification_needed=False,
                          clarification_reasons=[])


def _draft(tasks: list[dict]) -> PlanDraft:
    base = plan_response(None)
    return PlanDraft.model_validate({**base, "tasks": tasks})


def _ui(key, reqs, deps=(), files=()):
    t = task(key, f"UI {key}", "UI_DEVELOPMENT", reqs, deps=deps, caps=("ui.web",))
    t["files_hint"] = list(files)
    return t


def _design(key, reqs, deps=()):
    return task(key, f"Design {key}", "UI_DESIGN", reqs, deps=deps, caps=("design.ui", "design.preview"))


# ------------------------------------------------------------------ registry & routing
def test_design_agent_is_registered_and_wins_ui_design_tasks():
    agents = load_registry(ROOT / "agents")
    design = next(a for a in agents if a.id == "uiux-design")
    assert design.adapter.type == "design" and TaskType.UI_DESIGN in design.supported_task_types
    assert design.permissions == ["read_repo"] and not design.test_only
    t = PlannedTask.model_validate(_design("T-01", ["R-001"]))
    a = route(t, agents)
    assert a.agent_id == "uiux-design"                                   # a real agent beats the "*" stand-ins
    ui = PlannedTask.model_validate(_ui("T-02", ["R-001"]))
    assert route(ui, agents).agent_id != "uiux-design"                    # it never takes implementation work


def test_design_adapter_runs_the_design_agent(tmp_path):
    agents = load_registry(ROOT / "agents")
    design = next(a for a in agents if a.id == "uiux-design")
    from poa.contracts import TaskContract
    from test_execution import make, to_contracts
    from test_design_flow import designer_output
    p, _ = make(tmp_path)
    rid = to_contracts(p)
    key = p.store.tasks(rid)[0]["key"]
    c = p.store.get(rid, f"contract:{key}", TaskContract)
    llm = LLMService(FakeBackend({"designer": lambda r: designer_output()}), ModelConfig())
    out = DesignAdapter(llm).dispatch(c, design, tmp_path)
    assert out.accepted
    res = AgentResult.model_validate(json.loads((inbox(tmp_path, rid) / f"{key}.result.json").read_text(encoding="utf-8")))
    assert res.status == ResultStatus.SUCCESS and any(e.kind == "design_version" for e in res.evidence)


# ------------------------------------------------------------------ policy
def test_design_policy_loads_and_projects_only_tighten(tmp_path):
    pol = load_policy(ROOT / "config" / "policy.toml")
    assert pol.design_mode in ("off", "optional", "required") and pol.design_max_iterations >= 1
    (tmp_path / "projects").mkdir()
    (tmp_path / "policy.toml").write_text((ROOT / "config" / "policy.toml").read_text(encoding="utf-8")
                                          .replace('mode = "required"', 'mode = "optional"'), encoding="utf-8")
    (tmp_path / "projects" / "strict.toml").write_text('[design]\nmode = "required"\n', encoding="utf-8")
    (tmp_path / "projects" / "loose.toml").write_text('[design]\nmode = "off"\n', encoding="utf-8")
    pol = load_policy(tmp_path / "policy.toml")
    assert pol.design_mode == "optional"
    assert pol.design_mode_for("strict") == "required"
    assert pol.design_mode_for("loose") == "optional"                    # a project cannot loosen the global gate
    assert most_restrictive_design("off", None, "optional") == "optional"
    with pytest.raises(ValueError):
        most_restrictive_design("sometimes")


# ------------------------------------------------------------------ plan rule
def test_required_mode_rejects_ui_work_without_a_design_task():
    reqs = _reqs()
    draft = _draft([_ui("T-01", ["R-001"])])
    issues = design_plan_issues(draft, reqs, "required")
    assert [i.code for i in issues if i.severity.value == "ERROR"] == ["DESIGN_TASK_MISSING"]
    assert design_plan_issues(draft, reqs, "optional")[0].severity.value == "WARNING"
    assert design_plan_issues(draft, reqs, "off") == []


def test_design_must_precede_ui_work_for_the_same_requirement():
    reqs = _reqs()
    ok = _draft([_design("T-01", ["R-001"]), _ui("T-02", ["R-001"], deps=["T-01"]), _ui("T-03", ["R-001"], deps=["T-02"])])
    assert not [i for i in design_plan_issues(ok, reqs, "required") if i.severity.value == "ERROR"]
    other_req = _draft([_design("T-01", ["R-003"]), _ui("T-02", ["R-001"], deps=["T-01"])])
    assert "DESIGN_TASK_MISSING" in [i.code for i in design_plan_issues(other_req, reqs, "required")]
    inverted = _draft([_ui("T-01", ["R-001"]), _design("T-02", ["R-001"], deps=["T-01"])])
    codes = [i.code for i in design_plan_issues(inverted, reqs, "required")]
    assert "DESIGN_AFTER_BUILD" in codes and "DESIGN_TASK_MISSING" in codes


def test_backend_task_touching_ui_files_counts_as_ui_work():
    t = task("T-01", "Add template", "BACKEND_DEVELOPMENT", ["R-001"])
    t["files_hint"] = ["app/templates/leave.html"]
    draft = _draft([t, task("T-02", "API", "API_DEVELOPMENT", ["R-001"])])
    assert [x.key for x in ui_tasks(draft)] == ["T-01"]
    assert planner_design_rules("required") and planner_design_rules("off") == ""


def test_planner_gets_design_rule_and_replans_on_missing_design(tmp_path):
    """End to end through Pipeline._plan: under 'required' a plan with UI work and no design is sent back to the
    planner with the validator's feedback, and the corrected plan is accepted."""
    from poa.pipeline import Pipeline
    from poa.store.db import Store
    from conftest import INPUTS, DEMO, gap_response
    calls = []

    def planner(r):
        calls.append(r)
        tasks = [task("T-01", "Leave form UI", "UI_DEVELOPMENT", ["R-001", "R-002", "R-003", "R-004"], caps=("ui.web",),
                      covers=["R-001/AC-1", "R-002/AC-1", "R-003/AC-1", "R-003/AC-2", "R-004/AC-1"])]
        if len(calls) > 1:                                               # the replanning attempt adds the design task
            tasks = [_design("T-02", ["R-001", "R-002", "R-003", "R-004"]), {**tasks[0], "depends_on": ["T-02"]}]
        return {**plan_response(r), "tasks": tasks}

    def analyst(r):
        return gap_response(r) if r.purpose.startswith("gap") else analysis_response(clarified=True)
    store = Store(f"sqlite:///{(tmp_path / 'poa.db').as_posix()}")
    pol = load_policy(ROOT / "config" / "policy.toml")
    pol.design_mode = "required"
    p = Pipeline(store=store, llm=LLMService(FakeBackend({"analyst": analyst, "planner": planner}), ModelConfig(), store),
                 policy=pol, agents=load_registry(ROOT / "agents"), home=tmp_path)
    rid = p.start("UI", [INPUTS / "leave-enhancements-brd.md"], [], DEMO)
    p.advance(rid)
    assert "UI_DESIGN" in calls[0].system and "design approval REQUIRED" in calls[0].system
    plan = p.store.get(rid, "plan", Plan)
    assert len(calls) == 2 and "DESIGN_TASK_MISSING" not in [i.code for i in plan.issues]
    assert "no UI_DESIGN task" in calls[1].user                          # validator feedback reached the planner
    assign = {a.task_key: a.agent_id for a in plan.assignments}
    assert assign["T-02"] == "uiux-design"


# ------------------------------------------------------------------ resource catalog & library adoption
def test_catalog_is_valid_and_covers_every_requested_category():
    cat = load_catalog()
    assert {r.category for r in cat} >= {"inspiration", "components", "styling", "animation", "icons", "assets", "charts", "testing"}
    assert all(r.url.startswith("https://") for r in cat)
    assert all(r.adopt == "reference" for r in cat if r.category == "inspiration")


def test_plain_html_project_cannot_adopt_react_libraries():
    cat = load_catalog()
    stacks = project_stacks(["FastAPI", "SQLAlchemy"], [])
    rows = {r["id"]: r for r in classify(cat, stacks, [])}
    assert rows["shadcn-ui"]["status"] == "INCOMPATIBLE" and rows["recharts"]["status"] == "INCOMPATIBLE"
    assert rows["lucide"]["status"] == "COMPATIBLE" and rows["echarts"]["status"] == "COMPATIBLE"
    assert rows["dribbble"]["status"] == "REFERENCE"
    text = catalog_prompt(list(rows.values()))
    assert "shadcn" not in text and "Lucide" in text


def test_react_project_prefers_what_it_already_uses():
    cat = load_catalog()
    deps = ["react", "react-dom", "tailwindcss", "@radix-ui/react-dialog", "recharts"]
    rows = classify(cat, project_stacks(["React"], deps), deps)
    by = {r["id"]: r for r in rows}
    assert by["radix-ui"]["status"] == "IN_PROJECT" and by["recharts"]["status"] == "IN_PROJECT"
    assert by["shadcn-ui"]["status"] == "COMPATIBLE"
    assert catalog_prompt(rows).index("IN_PROJECT") < catalog_prompt(rows).index("COMPATIBLE components")


def test_dependency_adoption_rule():
    cat = load_catalog()
    rows = classify(cat, project_stacks([], []), [])
    issues = {i.code: i for i in check_dependencies([
        {"id": "dribbble", "justification": "nice"},
        {"id": "shadcn-ui", "justification": "components"},
        {"id": "echarts", "justification": ""},
        {"id": "lucide", "justification": "icons for actions"},
        {"id": "gsap", "justification": "hero animation"},
        {"id": "left-pad", "justification": ""}], rows)}
    assert issues["REFERENCE_USED_AS_DEPENDENCY"].severity.value == "ERROR"
    assert issues["DEPENDENCY_INCOMPATIBLE_STACK"].subject == "shadcn-ui"
    assert issues["DEPENDENCY_UNJUSTIFIED"].severity.value == "ERROR"
    assert issues["RESOURCE_CONTEXT_MISMATCH"].subject == "gsap"
    assert "DEPENDENCY_NOT_IN_CATALOG" in issues


def test_designs_start_immediately_and_builders_never_need_design_capabilities():
    reqs = _reqs()
    arch = task("T-01", "Backend architecture", "ARCHITECTURE_DESIGN", ["R-001"], caps=("architecture",))
    design = _design("T-02", ["R-001"], deps=["T-01"])                  # waits on architecture: never starts on a host
    build = _ui("T-03", ["R-001"], deps=["T-02"])
    codes = [i.code for i in design_plan_issues(_draft([arch, design, build]), reqs, "required")]
    assert "DESIGN_WAITS_ON_BUILD" in codes
    ok = _draft([_design("T-01", ["R-001"]), _ui("T-02", ["R-001"], deps=["T-01"])])
    assert not [i for i in design_plan_issues(ok, reqs, "required") if i.severity.value == "ERROR"]
    wrong_caps = {**_ui("T-02", ["R-001"], deps=["T-01"]), "required_capabilities": ["design.ui"]}
    d = _draft([_design("T-01", ["R-001"]), wrong_caps])
    found = {i.code: i for i in design_plan_issues(d, reqs, "required")}
    assert found["BUILD_TASK_WITH_DESIGN_CAPABILITY"].severity.value == "WARNING"     # repaired, not PLAN_INVALID
    assert d.tasks[1].required_capabilities == ["ui.web"]
    live = {**_ui("T-02", ["R-001"], deps=["T-01"]), "required_capabilities": ["ui.web", "ui.react", "design.ux_workflow"]}
    d = _draft([_design("T-01", ["R-001"]), live])                     # the case seen on the live site
    assert not [i for i in design_plan_issues(d, reqs, "required") if i.severity.value == "ERROR"]
    assert d.tasks[1].required_capabilities == ["ui.web", "ui.react"]
    assert "ONE UI_DESIGN task per screen" in planner_design_rules("required")
