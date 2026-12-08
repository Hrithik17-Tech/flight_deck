"""Solution design, task DAG and task contract (MP §8, §9)."""
from __future__ import annotations

from enum import Enum

from .common import Level, Priority, Strict, TaskType, ValidationIssue
from .project import Evidence
from .design import DesignHandoff


class VerificationMethod(str, Enum):
    AUTOMATED_TEST = "AUTOMATED_TEST"
    BUILD = "BUILD"
    STATIC_CHECK = "STATIC_CHECK"
    INSPECTION = "INSPECTION"     # reviewer reads the diff / artifact
    DEMO = "DEMO"                 # observable behaviour
    ANALYSIS = "ANALYSIS"         # for research / design tasks


class PlannedCriterion(Strict):
    id: str                                   # TAC-1 (unique within task)
    statement: str
    verification_method: VerificationMethod
    covers: list[str]                         # requirement criteria it proves, as "R-001/AC-1"


class PlannedTask(Strict):
    key: str                                  # T-01
    title: str
    type: TaskType
    objective: str
    description: str
    requirement_keys: list[str]
    depends_on: list[str]                     # task keys
    required_capabilities: list[str]          # capability tags, matched against agent manifests
    technologies: list[str]
    in_scope: list[str]
    out_of_scope: list[str]
    files_hint: list[str]                     # expected files/areas to touch (repo-relative)
    business_rules: list[str]
    edge_cases: list[str]
    acceptance_criteria: list[PlannedCriterion]
    expected_artifacts: list[str]
    risk: Level
    priority: Priority


class Alternative(Strict):
    name: str
    description: str
    pros: list[str]
    cons: list[str]
    why_not_chosen: str


class SolutionDesign(Strict):
    summary: str
    approach_rationale: str
    reuse: list[str]                          # existing components reused / extended
    alternatives: list[Alternative]           # only when materially different
    risks: list[str]
    assumptions: list[str]


class PlanDraft(Strict):
    """Structure the Planner returns."""
    solution: SolutionDesign
    tasks: list[PlannedTask]
    open_questions: list[str]


class Assignment(Strict):
    task_key: str
    agent_id: str | None                      # None = no capable agent (missing capability)
    score: float
    reason: str
    candidates: list[str]
    missing_capabilities: list[str]


class Plan(Strict):
    run_id: str
    version: int
    requirement_set_version: int
    gap_report_version: int
    draft: PlanDraft
    waves: list[list[str]]                    # topological levels: tasks in one wave may run in parallel
    assignments: list[Assignment]
    task_risk: dict[str, Level]               # effective risk after the policy floor
    approval_required: bool
    approval_reasons: list[str]
    issues: list[ValidationIssue]


class RetryPolicy(Strict):
    max_attempts: int = 3
    backoff_seconds: list[int] = [30, 120, 600]


class SourceReference(Strict):
    segment_id: str
    anchor: str
    quote: str


class TaskContract(Strict):
    """Immutable once dispatched. A change creates a new version (MP §9 rules 2-4)."""
    contract_id: str                          # <task_id>@v<version>
    task_id: str                              # RUN-xxxx:T-01
    version: int
    run_id: str
    project_id: str
    plan_version: int
    requirement_set_version: int
    parent_requirement_keys: list[str]
    title: str
    type: TaskType
    objective: str
    description: str
    context: str                              # concise background: business objective + solution summary
    source_references: list[SourceReference]
    project_references: list[Evidence]
    existing_functionality: list[str]
    required_modifications: list[str]
    expected_outcome: str
    scope_in: list[str]
    scope_out: list[str]
    files_hint: list[str]
    dependencies: list[str]                   # upstream task ids
    upstream_results: list[str]               # summaries of verified upstream results (filled at dispatch)
    assumptions: list[str]
    constraints: list[str]
    business_rules: list[str]
    edge_cases: list[str]
    acceptance_criteria: list[PlannedCriterion]
    requirement_criteria: list[str]           # "R-001/AC-1: statement" the task must help satisfy
    verification_requirements: list[str]
    risk: Level
    priority: Priority
    assigned_agent: str | None
    required_capabilities: list[str]
    permissions: list[str]
    execution_mode: str                       # from the agent manifest, e.g. "isolated_worktree", "read_only"
    approval_status: str                      # NOT_REQUIRED | PENDING | APPROVED
    expected_artifacts: list[str]
    expected_evidence: list[str]
    retry_policy: RetryPolicy
    time_limit_seconds: int
    cost_limit_usd: float
    workspace: str = ""                       # isolated working copy prepared by POA for this attempt
    verification_command: str = ""            # the exact test command POA will run to verify (run it yourself first)
    base_ref: str = ""                        # commit the workspace started from (diffs are measured against it)
    attempt: int = 1
    previous_attempts: list[str] = []         # what went wrong before: errors, failed criteria, verifier feedback
    design_handoff: DesignHandoff | None = None   # approved UI design this task must implement (UI work only)
    result_schema: str = "poa.agent_result/v1"
    content_hash: str = ""                    # sha256 over everything above; set by the contract builder
