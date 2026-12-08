"""Agent capability manifest, agent result contract, verification and decision records (MP §7, §11, §12, §6)."""
from __future__ import annotations

from enum import Enum

from .common import Level, ResultStatus, Strict, TaskType, VerificationStatus


class AdapterSpec(Strict):
    type: str                                 # "handoff" | "http" | "claude_api" (registered adapter types)
    config: dict[str, str] = {}


class AgentManifest(Strict):
    id: str
    name: str
    description: str
    version: str
    responsibilities: list[str]
    capabilities: list[str]                   # capability tags, e.g. "backend.dotnet", "db.sqlserver", "tests.xunit"
    supported_task_types: list[TaskType]
    technologies: list[str]
    input_requirements: list[str] = []
    output_format: str = "poa.agent_result/v1"
    tools: list[str] = []
    permissions: list[str] = []               # what it may do; POA never grants more
    execution_mode: str = "isolated_worktree"
    dependencies: list[str] = []
    constraints: list[str] = []
    adapter: AdapterSpec
    reliability: float = 0.5                  # prior; replaced by measured success rate once history exists
    cost_tier: int = 2                        # 1 cheap .. 3 expensive
    latency_tier: int = 2
    available: bool = True
    test_only: bool = False                   # stand-in agents used before the real agents exist


class CriterionOutcome(str, Enum):
    MET = "MET"
    PARTIAL = "PARTIAL"
    NOT_MET = "NOT_MET"
    NOT_TESTED = "NOT_TESTED"


class CriterionResult(Strict):
    criterion_id: str                         # TAC-n of the contract
    outcome: CriterionOutcome
    evidence: str


class ArtifactRef(Strict):
    path: str
    kind: str                                 # source | test | doc | log | report | diff
    description: str
    sha256: str = ""


class CodeChange(Strict):
    path: str
    change_type: str                          # added | modified | deleted
    summary: str


class TestRun(Strict):
    name: str
    command: str
    outcome: str                              # passed | failed | error | skipped
    output_excerpt: str


class EvidenceItem(Strict):
    kind: str                                 # test_output | build_log | diff | api_response | screenshot | note
    description: str
    content: str


class PullRequestRef(Strict):
    """C6: the pull request an agent opened (Build Agent / Repo Relay). A human merges it, never an agent."""
    url: str
    number: str = ""
    repo: str = ""
    branch: str = ""
    base_branch: str = ""
    head_sha: str = ""
    state: str = "open"                       # open | merged | closed
    review: str = ""                          # "" | approved | changes_requested | commented


class CiCheck(Strict):
    """C6: one CI result on the pull request's head commit."""
    name: str
    status: str                               # queued | in_progress | completed
    conclusion: str = ""                      # success | failure | neutral | cancelled | timed_out | skipped
    url: str = ""
    summary: str = ""


class AgentResult(Strict):
    """What every agent must return (MP §11). Claims here are *claims*; verification decides."""
    task_id: str
    contract_version: int
    agent_id: str
    agent_version: str
    execution_id: str
    status: ResultStatus
    summary: str
    detailed_result: str
    artifacts: list[ArtifactRef] = []
    code_changes: list[CodeChange] = []
    evidence: list[EvidenceItem] = []
    tests_performed: list[TestRun] = []
    acceptance_criteria: list[CriterionResult] = []
    assumptions: list[str] = []
    issues: list[str] = []
    errors: list[str] = []
    blockers: list[str] = []
    risks: list[str] = []
    recommendations: list[str] = []
    dependencies_discovered: list[str] = []
    follow_up_tasks: list[str] = []
    duration_seconds: float = 0.0
    cost_usd: float = 0.0
    failure_category: str = ""                # agent's hint when not SUCCESS: TRANSIENT | EXECUTION |
                                              # SPECIFICATION | PLANNING | BLOCKED (POA re-classifies)
    # C6 additions (all optional, so older agents stay valid). request_id / task_key are C1: when given they must
    # match the task the result is posted to.
    request_id: str = ""
    task_key: str = ""
    branch: str = ""
    pull_request: PullRequestRef | None = None
    ci_checks: list[CiCheck] = []


class CheckResult(Strict):
    level: int                                # 1 deterministic, 2 evidence, 3 reasoning
    name: str
    passed: bool
    detail: str


class Verification(Strict):
    task_id: str
    contract_version: int
    execution_id: str
    status: VerificationStatus
    checks: list[CheckResult]
    criteria: list[CriterionResult]           # verifier's own assessment, not the executor's
    missing_evidence: list[str]
    warnings: list[str]
    verifier: str


class CriterionAssessment(Strict):
    criterion_id: str
    outcome: CriterionOutcome
    evidence: str                             # what in the diff / test output / artifact supports the outcome
    notes: str


class SecurityConcern(Strict):
    concern: str
    is_actual_problem: bool                   # false for observations such as "no secrets are exposed"
    severity: Level                           # how serious the problem would be


class VerifierAssessment(Strict):
    """Structure the independent Verifier role returns (Level 3)."""
    criteria: list[CriterionAssessment]
    requirement_fulfilment: str               # does the change actually serve the parent requirements?
    business_rule_violations: list[str]
    unhandled_edge_cases: list[str]
    regression_risks: list[str]
    security_concerns: list[SecurityConcern]
    scope_violations: list[str]               # work outside the contract scope
    plan_deviation: str                       # how the implementation differs from the approved plan ("" if none)
    recommendation: str                       # what a remediation attempt must change ("" if nothing)


class FailureCategory(str, Enum):
    TRANSIENT = "TRANSIENT"
    EXECUTION = "EXECUTION"
    SPECIFICATION = "SPECIFICATION"
    PLANNING = "PLANNING"
    VERIFICATION = "VERIFICATION"
    BLOCKED = "BLOCKED"


class FailureRecord(Strict):
    id: str
    run_id: str
    task_key: str
    attempt: int
    category: FailureCategory
    root_cause: str
    detail: str
    action: str                               # what POA did / recommends
    status: str                               # RECOVERING | ESCALATED | RESOLVED | CLOSED (task/run cancelled)
    created_at: str
    resolved_at: str = ""


class DecisionKind(str, Enum):
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    CHANGES_REQUESTED = "CHANGES_REQUESTED"
    ANSWERED = "ANSWERED"                     # clarification answers supplied
    REASSIGNED = "REASSIGNED"                 # human routing override
    RETRIED = "RETRIED"                       # human retry of a blocked task
    CANCELLED = "CANCELLED"                   # human cancelled a task or the run


class Decision(Strict):
    id: str
    run_id: str
    subject: str                              # "requirements@v2", "plan@v1", "task:T-03@v1"
    kind: DecisionKind
    actor: str
    reason: str
    created_at: str
