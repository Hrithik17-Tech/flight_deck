"""UI/UX design contracts: the existing-UI inventory (deterministic), the designer's output (model), and stored design
versions with their checks and approval binding."""
from __future__ import annotations

from enum import Enum

from .common import Strict, ValidationIssue


# ------------------------------------------------------------------ existing UI inventory (poa/intel/ui_inventory.py)
class UIToken(Strict):
    name: str                 # --accent, $primary
    value: str
    scope: str                # selector or file scope, e.g. ":root", ":root[data-theme=\"dark\"]"
    path: str
    line: int


class UIValue(Strict):
    value: str                # #2a78d6, 14px, Inter
    count: int


class UIComponent(Strict):
    name: str
    kind: str                 # css_class | component | page
    path: str
    line: int
    uses: int = 0             # how often it appears in markup / templates (0 = unknown)


class UIPattern(Strict):
    name: str                 # modal, table, tabs, form, toast, chart, filter, navigation, card, badge, ...
    evidence: list[str]       # "path:line name"


class UIRoute(Strict):
    route: str
    path: str
    line: int


class UIInventory(Strict):
    root: str
    frameworks: list[str]             # React, Vue, plain HTML, Razor, ...
    ui_libraries: list[str]           # catalog ids already in the project
    dependencies: list[str]           # package.json dependency names
    ui_files: list[str]
    tokens: list[UIToken]
    palette: list[UIValue]            # colour literals by frequency (exposes inconsistency)
    fonts: list[UIValue]
    font_sizes: list[UIValue]
    spacing: list[UIValue]
    radii: list[UIValue]
    breakpoints: list[UIValue]
    components: list[UIComponent]
    patterns: list[UIPattern]
    routes: list[UIRoute]
    themes: list[str]                 # token scopes that look like themes (dark mode etc.)
    warnings: list[str]

    def is_empty(self) -> bool:
        return not self.ui_files


# ------------------------------------------------------------------ designer output (model, structured)
class ComponentApproach(str, Enum):
    REUSE = "REUSE"
    EXTEND = "EXTEND"
    NEW = "NEW"
    REDESIGN = "REDESIGN"


class ChangeLevel(str, Enum):
    INITIAL = "INITIAL"
    POLISH = "POLISH"
    COMPONENT = "COMPONENT"
    WORKFLOW = "WORKFLOW"
    REDESIGN = "REDESIGN"


class ComponentDecision(Strict):
    name: str
    approach: ComponentApproach
    existing_ref: str                 # "path:line" of the existing component for REUSE/EXTEND/REDESIGN, else ""
    current_behavior: str
    proposed_behavior: str
    modifications: list[str]
    impacted_pages: list[str]
    regression_risk: str


class DesignState(Strict):
    name: str                         # default | loading | empty | error | success | ...
    description: str


class ProposedDependency(Strict):
    id: str                           # catalog id (config/design_resources.toml) or package name
    justification: str


class DesignSummary(Strict):
    objective: str
    major_changes: list[str]
    key_decisions: list[str]
    user_workflow: list[str]


class DesignerOutput(Strict):
    summary: DesignSummary
    personas: list[str]
    information_architecture: str
    layout_regions: list[str]
    responsive_behavior: list[str]    # per breakpoint: desktop / tablet / mobile
    components: list[ComponentDecision]
    interactions: list[str]
    states: list[DesignState]
    tokens_used: list[str]            # existing token names reused
    new_tokens: list[str]             # "name: value — why"
    dependencies: list[ProposedDependency]
    accessibility: list[str]
    inspiration: list[str]            # patterns referenced (catalog id + pattern), never copied content
    limitations: list[str]            # what the preview cannot faithfully show
    change_level: ChangeLevel
    changed_regions: list[str]
    changes_from_previous: list[str]
    locked_decisions: list[str]       # decisions the user approved or pinned; must survive later iterations
    preview_html: str                 # self-contained page: inline CSS/JS, simulated data, state switcher


# ------------------------------------------------------------------ stored design version
class PreviewCheck(Strict):
    name: str
    status: str                       # PASS | FAIL | WARN | NOT_TESTED
    detail: str
    blocking: bool = True


class DesignVersion(Strict):
    run_id: str
    task_key: str
    version: int                      # V1, V2, ... per design task
    parent_version: int | None
    contract_version: int
    feedback: str                     # the request that produced this version ("" for V1)
    output: DesignerOutput
    preview_sha256: str
    spec_sha256: str
    checks: list[PreviewCheck]
    issues: list[ValidationIssue]
    regenerations: int                # automatic fix rounds after failed checks
    status: str                       # IN_REVIEW | CHECKS_FAILED | APPROVED | CHANGES_REQUESTED | REJECTED | SUPERSEDED
    created_at: str
    screenshots: dict[str, str] = {}  # width -> screenshot path (PNG) when rendered
    standard: str = ""                # design standard whose preview kit is composed into preview_html ("" = none)

    @property
    def blocking_failures(self) -> list[PreviewCheck]:
        return [c for c in self.checks if c.blocking and c.status == "FAIL"]


# ------------------------------------------------------------------ approved design handoff (in the implementation contract)
class DesignHandoff(Strict):
    """Everything an implementation agent needs to build the approved design without reinterpreting it. Bound to one
    exact approved version by its hashes; POA re-checks the binding at every dispatch."""
    design_task: str
    version: int
    preview_sha256: str
    spec_sha256: str
    approved_by: str
    approved_at: str
    approval_note: str
    preview_ref: str                  # dashboard/API path of the approved preview
    objective: str
    requirement_keys: list[str]
    user_workflow: list[str]
    key_decisions: list[str]
    locked_decisions: list[str]
    layout_regions: list[str]
    responsive_behavior: list[str]
    components: list[ComponentDecision]
    interactions: list[str]
    states: list[DesignState]
    tokens_used: list[str]
    new_tokens: list[str]
    approved_dependencies: list[ProposedDependency]
    accessibility: list[str]
    limitations: list[str]
    preview_excerpt: str              # the approved preview markup (reference for structure and CSS), possibly truncated
    instructions: list[str]           # source-of-truth and deviation rules
