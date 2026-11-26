"""Risk floor and approval policy (MP §6, §2.6). Deterministic.

* Effective risk = max(model-suggested risk, rule floor). A model can raise risk, never lower it.
* Approval mode resolution: the most restrictive of global, project, run and task settings wins.
"""
from __future__ import annotations

import re
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

from ..contracts import (Level, LEVEL_ORDER, PlannedTask, RequirementSet, max_level)

MODES = ["autonomous", "approve_high_up", "approve_medium_up", "approve_all"]   # least -> most restrictive
DESIGN_MODES = ["off", "optional", "required"]                                  # least -> most restrictive


@dataclass
class Policy:
    approval_mode: str = "approve_medium_up"
    type_floor: dict[str, Level] = field(default_factory=dict)
    keyword_floor: list[tuple[re.Pattern, Level]] = field(default_factory=list)
    block_on_contradictions: bool = True
    block_on_ambiguity: Level = Level.HIGH
    block_on_missing_info: Level = Level.HIGH
    block_on_speculative_must: bool = True
    max_tasks: int = 30
    max_parallel: int = 3
    max_run_cost_usd: float = 5.0
    project_modes: dict[str, str] = field(default_factory=dict)     # config/projects/<project_id>.toml
    design_mode: str = "off"                  # off | optional | required  ([design] in policy.toml)
    design_max_iterations: int = 8            # design versions per UI_DESIGN task before a human must intervene
    design_preview_checks: str = "required"   # required | advisory: deterministic preview checks block review
    project_design_modes: dict[str, str] = field(default_factory=dict)

    def design_mode_for(self, project_id: str | None) -> str:
        """Projects can only make the design gate stricter, never looser."""
        from ..planning.design import most_restrictive_design
        return most_restrictive_design(self.design_mode, self.project_design_modes.get(project_id or ""))


def load_policy(path: Path) -> Policy:
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    p = Policy()
    p.approval_mode = data.get("approval", {}).get("mode", p.approval_mode)
    if p.approval_mode not in MODES:
        raise ValueError(f"unknown approval mode {p.approval_mode!r}; expected one of {MODES}")
    floors = data.get("risk_floor", {})
    p.type_floor = {k: Level(v) for k, v in floors.get("task_type", {}).items()}
    for rule in floors.get("keyword", []):
        pat = re.compile(r"\b(" + "|".join(re.escape(t) for t in rule["terms"]) + r")\w*", re.IGNORECASE)
        p.keyword_floor.append((pat, Level(rule["level"])))
    g = data.get("gate_a", {})
    p.block_on_contradictions = g.get("block_on_contradictions", p.block_on_contradictions)
    p.block_on_ambiguity = Level(g.get("block_on_ambiguity_impact", p.block_on_ambiguity.value))
    p.block_on_missing_info = Level(g.get("block_on_missing_info_impact", p.block_on_missing_info.value))
    p.block_on_speculative_must = g.get("block_on_speculative_must", p.block_on_speculative_must)
    projects = path.parent / "projects"
    if projects.is_dir():
        for f in sorted(projects.glob("*.toml")):
            proj = tomllib.loads(f.read_text(encoding="utf-8"))
            mode = proj.get("approval", {}).get("mode")
            if mode:
                if mode not in MODES:
                    raise ValueError(f"{f.name}: unknown approval mode {mode!r}")
                p.project_modes[f.stem] = mode
            dmode = proj.get("design", {}).get("mode")
            if dmode:
                if dmode not in DESIGN_MODES:
                    raise ValueError(f"{f.name}: unknown design mode {dmode!r}")
                p.project_design_modes[f.stem] = dmode
    d = data.get("design", {})
    p.design_mode = d.get("mode", p.design_mode)
    if p.design_mode not in DESIGN_MODES:
        raise ValueError(f"unknown design mode {p.design_mode!r}; expected one of {DESIGN_MODES}")
    p.design_max_iterations = int(d.get("max_iterations", p.design_max_iterations))
    p.design_preview_checks = d.get("preview_checks", p.design_preview_checks)
    if p.design_preview_checks not in ("required", "advisory"):
        raise ValueError(f"unknown preview_checks {p.design_preview_checks!r}; expected required | advisory")
    lim = data.get("limits", {})
    p.max_tasks = lim.get("max_tasks", p.max_tasks)
    p.max_parallel = lim.get("max_parallel", p.max_parallel)
    p.max_run_cost_usd = float(lim.get("max_run_cost_usd", p.max_run_cost_usd))
    return p


def most_restrictive(*modes: str | None) -> str:
    present = [m for m in modes if m]
    for m in present:
        if m not in MODES:
            raise ValueError(f"unknown approval mode {m!r}")
    return max(present, key=MODES.index) if present else "approve_all"


def task_risk(task: PlannedTask, policy: Policy) -> tuple[Level, list[str]]:
    level, reasons = task.risk, [f"planner assessed {task.risk.value}"]
    floor = policy.type_floor.get(task.type.value)
    if floor and LEVEL_ORDER.index(floor) > LEVEL_ORDER.index(level):
        level = floor
        reasons.append(f"task type {task.type.value} has floor {floor.value}")
    text = " ".join([task.title, task.objective, task.description, *task.in_scope, *task.files_hint])
    for pat, lvl in policy.keyword_floor:
        m = pat.search(text)
        if m and LEVEL_ORDER.index(lvl) > LEVEL_ORDER.index(level):
            level = lvl
            reasons.append(f"mentions '{m.group(0)}' (floor {lvl.value})")
    return level, reasons


def needs_approval(risk: Level, mode: str) -> bool:
    if mode == "approve_all":
        return True
    if mode == "approve_medium_up":
        return risk != Level.LOW
    if mode == "approve_high_up":
        return risk in (Level.HIGH, Level.CRITICAL)
    return risk == Level.CRITICAL           # autonomous: critical work is never fully autonomous


_STOP = {"what", "which", "should", "would", "does", "that", "this", "with", "from", "have", "will", "must", "exact",
         "exactly", "detailed", "details", "confirm", "please", "there", "their", "about", "into", "they", "when", "where",
         "whether", "were", "been", "being", "only", "also", "more", "less", "than", "each", "every", "need", "needs",
         "required", "requirement", "requirements", "specific", "clarify", "clarification", "definitive", "final"}


def _words(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z]{4,}", text.lower()) if w not in _STOP}


def answered_by(question: str, answers: list[tuple[str, str]]) -> str | None:
    """Segment id of a clarification that already answers `question` (deterministic word overlap), or None."""
    q = _words(question)
    if not q:
        return None
    for sid, text in answers:
        shared = q & _words(text)
        if len(shared) >= 2 and len(shared) / len(q) >= 0.3:
            return sid
    return None


def gate_a(reqs: RequirementSet, policy: Policy, answers: list[tuple[str, str]] | None = None,
           suppressed: list[str] | None = None) -> list[str]:
    """Reasons the requirement interpretation must go back to a human before planning. A question that a human
    clarification already answers does not block again (it is reported in `suppressed` instead)."""
    a = reqs.analysis
    answers = answers or []
    reasons: list[str] = []
    order = LEVEL_ORDER.index

    def add(item_id: str, question: str, context: str = ""):
        sid = answered_by(f"{question} {context}", answers)
        if sid and suppressed is not None:
            suppressed.append(f"{item_id}: '{question}' already answered by {sid}")
        elif not sid:
            reasons.append(f"{item_id}: {question}")

    if policy.block_on_contradictions:
        for c in a.contradictions:
            add(c.id, c.resolution_question, c.description)
    for x in a.ambiguities:
        if order(x.impact) >= order(policy.block_on_ambiguity):
            add(x.id, x.question, x.description)
    for x in a.missing_information:
        if order(x.impact) >= order(policy.block_on_missing_info):
            add(x.id, x.question, x.description)
    if policy.block_on_speculative_must:
        reasons += [f"{r.key}: MUST requirement is only {r.confidence.value} — please confirm it"
                    for r in a.requirements if r.priority.value == "MUST" and r.confidence.value in
                    ("SPECULATIVE", "CONTRADICTED")]
    return reasons


__all__ = ["Policy", "load_policy", "most_restrictive", "task_risk", "needs_approval", "gate_a", "max_level", "MODES"]
