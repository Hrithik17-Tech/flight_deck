"""Design-phase rules (UX §3, §10): which work has UI impact, and the deterministic guarantee that no UI is built
before a design for it exists in the plan. Approval of a specific design version is enforced at execution time
(a UI_DESIGN task is VERIFIED only by a human approving a version, and dependants start only after VERIFIED)."""
from __future__ import annotations

from ..contracts import PlanDraft, RequirementSet, RequirementType, Severity, TaskType, ValidationIssue

DESIGN_MODES = ["off", "optional", "required"]          # least -> most restrictive
UI_EXTENSIONS = (".html", ".htm", ".css", ".scss", ".sass", ".less", ".tsx", ".jsx", ".vue", ".svelte",
                 ".cshtml", ".razor", ".hbs", ".ejs", ".twig")


def most_restrictive_design(*modes: str | None) -> str:
    given = [m for m in modes if m]
    for m in given:
        if m not in DESIGN_MODES:
            raise ValueError(f"unknown design mode {m!r}; expected one of {DESIGN_MODES}")
    return max(given, key=DESIGN_MODES.index) if given else "off"


def touches_ui_files(paths: list[str]) -> bool:
    return any(p.lower().split("?")[0].rstrip("/").endswith(UI_EXTENSIONS) or "/static/" in p.lower().replace("\\", "/")
               for p in paths)


def ui_requirement_keys(reqs: RequirementSet) -> set[str]:
    return {r.key for r in reqs.analysis.requirements if r.type == RequirementType.UI}


def ui_tasks(draft: PlanDraft) -> list:
    """Tasks that build or change UI: typed UI_DEVELOPMENT, or another build type whose files are UI files."""
    build = {TaskType.UI_DEVELOPMENT}
    return [t for t in draft.tasks if t.type in build or (t.type not in (TaskType.UI_DESIGN, TaskType.TESTING,
            TaskType.DOCUMENTATION, TaskType.VERIFICATION, TaskType.RESEARCH) and touches_ui_files(t.files_hint))]


def _ancestors(draft: PlanDraft, key: str) -> set[str]:
    deps = {t.key: t.depends_on for t in draft.tasks}
    seen: set[str] = set()
    stack = list(deps.get(key, []))
    while stack:
        k = stack.pop()
        if k not in seen:
            seen.add(k)
            stack.extend(deps.get(k, []))
    return seen


def design_plan_issues(draft: PlanDraft, reqs: RequirementSet, mode: str) -> list[ValidationIssue]:
    """mode required: every UI task needs a UI_DESIGN ancestor covering one of its requirements (ERROR, which sends
    the plan back to the planner). optional: the same finding is a WARNING. off: no findings."""
    if mode == "off":
        return []
    sev = Severity.ERROR if mode == "required" else Severity.WARNING
    by_key = {t.key: t for t in draft.tasks}
    issues: list[ValidationIssue] = []
    designs = [t for t in draft.tasks if t.type == TaskType.UI_DESIGN]
    for t in ui_tasks(draft):
        anc = _ancestors(draft, t.key)
        covering = [by_key[a] for a in anc if a in by_key and by_key[a].type == TaskType.UI_DESIGN
                    and set(by_key[a].requirement_keys) & set(t.requirement_keys)]
        if not covering:
            issues.append(ValidationIssue(
                severity=sev, code="DESIGN_TASK_MISSING", subject=t.key,
                message=f"{t.key} builds UI for {', '.join(t.requirement_keys) or 'no requirement'} but no UI_DESIGN task "
                        f"for those requirements precedes it; add one and make {t.key} depend on it",
                action_taken="" if sev == Severity.WARNING else "plan returned to the planner"))
    for d in designs:                                    # a design that depends on the UI it is supposed to shape
        built_first = [a for a in _ancestors(draft, d.key) if a in by_key and by_key[a] in ui_tasks(draft)
                       and set(by_key[a].requirement_keys) & set(d.requirement_keys)]
        if built_first:
            issues.append(ValidationIssue(severity=Severity.ERROR, code="DESIGN_AFTER_BUILD", subject=d.key,
                                          message=f"{d.key} (design) depends on UI work {built_first} for the same "
                                                  "requirements; the design must come first"))
    uncovered = ui_requirement_keys(reqs) - {k for t in [*ui_tasks(draft), *designs] for k in t.requirement_keys}
    if uncovered and mode == "required":
        issues.append(ValidationIssue(severity=Severity.WARNING, code="UI_REQUIREMENT_WITHOUT_UI_WORK",
                                      message=f"UI requirements {sorted(uncovered)} have no UI_DESIGN or UI task"))
    return issues


PLANNER_DESIGN_RULES = {
    "off": "",
    "optional": """
- UI work: when a requirement changes what users see or do in a user interface, you MAY add a UI_DESIGN task
  (capability "design.ui") before the UI_DEVELOPMENT tasks for it, and make them depend on it.""",
    "required": """
- UI work (policy: design approval REQUIRED): for every requirement that changes what users see or do in a user
  interface, add ONE UI_DESIGN task (required_capabilities ["design.ui", "design.preview"]) that produces the
  design and an interactive preview for those requirements, and make every UI_DEVELOPMENT task for them depend on
  it (directly or transitively). The design task must not depend on UI_DEVELOPMENT work for the same requirements.
  Its acceptance criteria use verification method DEMO (a human approves a specific preview version). Backend/API
  tasks that the UI needs do not have to wait for the design unless the design decides their shape.""",
}


def planner_design_rules(mode: str) -> str:
    return PLANNER_DESIGN_RULES.get(mode, "")
