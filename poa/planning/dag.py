"""Deterministic task-DAG validation (MP §8): references, cycles, coverage, verifiability.

Returns issues instead of raising so the caller can decide (an ERROR blocks dispatch; the plan is
sent back to the Planner with the issues as feedback)."""
from __future__ import annotations

from ..contracts import Classification, PlanDraft, RequirementSet, Severity, TaskType, ValidationIssue

PROOF_TYPES = {TaskType.TESTING, TaskType.VERIFICATION, TaskType.CODE_ANALYSIS}


def _issue(sev: Severity, code: str, msg: str, subject: str = "") -> ValidationIssue:
    return ValidationIssue(severity=sev, code=code, message=msg, subject=subject)


def topological_waves(tasks: dict[str, list[str]]) -> tuple[list[list[str]], list[str]]:
    """Kahn's algorithm by levels. Returns (waves, nodes_in_cycles)."""
    indeg = {k: 0 for k in tasks}
    children: dict[str, list[str]] = {k: [] for k in tasks}
    for k, deps in tasks.items():
        for d in deps:
            if d in tasks:
                indeg[k] += 1
                children[d].append(k)
    wave = sorted(k for k, n in indeg.items() if n == 0)
    waves: list[list[str]] = []
    seen = 0
    while wave:
        waves.append(wave)
        seen += len(wave)
        nxt = []
        for k in wave:
            for c in children[k]:
                indeg[c] -= 1
                if indeg[c] == 0:
                    nxt.append(c)
        wave = sorted(nxt)
    cyclic = sorted(k for k, n in indeg.items() if n > 0) if seen < len(tasks) else []
    return waves, cyclic


def validate_plan(draft: PlanDraft, reqs: RequirementSet,
                  classifications: dict[str, Classification] | None = None) -> tuple[list[list[str]], list[ValidationIssue]]:
    issues: list[ValidationIssue] = []
    classifications = classifications or {}
    keys = [t.key for t in draft.tasks]
    if not draft.tasks:
        issues.append(_issue(Severity.ERROR, "EMPTY_PLAN", "the plan contains no tasks"))
        return [], issues
    dupes = sorted({k for k in keys if keys.count(k) > 1})
    for k in dupes:
        issues.append(_issue(Severity.ERROR, "DUPLICATE_TASK_KEY", f"task key {k} is used more than once", k))

    req_index = {r.key: r for r in reqs.analysis.requirements}
    graph: dict[str, list[str]] = {}
    for t in draft.tasks:
        graph[t.key] = list(t.depends_on)
        for d in t.depends_on:
            if d == t.key:
                issues.append(_issue(Severity.ERROR, "SELF_DEPENDENCY", f"{t.key} depends on itself", t.key))
            elif d not in keys:
                issues.append(_issue(Severity.ERROR, "UNKNOWN_DEPENDENCY", f"{t.key} depends on unknown task {d}", t.key))
        for rk in t.requirement_keys:
            if rk not in req_index:
                issues.append(_issue(Severity.ERROR, "UNKNOWN_REQUIREMENT", f"{t.key} references unknown requirement {rk}", t.key))
        if not t.requirement_keys:
            issues.append(_issue(Severity.WARNING, "UNTRACED_TASK",
                                 f"{t.key} is not linked to any requirement (scope creep?)", t.key))
        if not t.acceptance_criteria:
            issues.append(_issue(Severity.ERROR, "NO_ACCEPTANCE_CRITERIA", f"{t.key} has no acceptance criteria", t.key))
        if not t.required_capabilities:
            issues.append(_issue(Severity.ERROR, "NO_CAPABILITIES", f"{t.key} declares no required capabilities", t.key))
        crit_ids = [c.id for c in t.acceptance_criteria]
        if len(set(crit_ids)) != len(crit_ids):
            issues.append(_issue(Severity.ERROR, "DUPLICATE_CRITERION_ID", f"{t.key} repeats a criterion id", t.key))
        for c in t.acceptance_criteria:
            for cov in c.covers:
                rk, _, ac = cov.partition("/")
                r = req_index.get(rk)
                if r is None or (ac and ac not in {x.id for x in r.acceptance_criteria}):
                    issues.append(_issue(Severity.WARNING, "UNKNOWN_CRITERION_REF",
                                         f"{t.key}/{c.id} covers unknown requirement criterion {cov}", t.key))

    waves, cyclic = topological_waves(graph)
    if cyclic:
        issues.append(_issue(Severity.ERROR, "CYCLE", f"circular dependency among {', '.join(cyclic)}"))

    # Coverage: no requirement may disappear during decomposition (MP §28 step 11, §29).
    covered = {rk for t in draft.tasks for rk in t.requirement_keys}
    covered_criteria = {cov for t in draft.tasks for c in t.acceptance_criteria for cov in c.covers}
    for rk, r in req_index.items():
        cls = classifications.get(rk)
        if cls == Classification.EXISTING:
            # "it already exists" is a claim, not a fact (MP §2.2): it must be proven by a test/verification task
            provers = [t for t in draft.tasks if rk in t.requirement_keys and t.type in PROOF_TYPES]
            if not provers:
                issues.append(_issue(Severity.ERROR, "EXISTING_NOT_PROVEN",
                                     f"{rk} is classified EXISTING but no TESTING/VERIFICATION task proves it", rk))
            continue
        if rk not in covered:
            issues.append(_issue(Severity.ERROR, "REQUIREMENT_NOT_COVERED",
                                 f"requirement {rk} ({r.title}) has no task", rk))
            continue
        for ac in r.acceptance_criteria:
            if f"{rk}/{ac.id}" not in covered_criteria:
                issues.append(_issue(Severity.WARNING, "CRITERION_NOT_COVERED",
                                     f"{rk}/{ac.id} is not proven by any task criterion", rk))
    return waves, issues
