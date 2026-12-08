"""Project intelligence and gap/impact analysis contracts (MP §3.4, §3.5, §16)."""
from __future__ import annotations

from enum import Enum

from .common import Classification, Confidence, Level, Strict, ValidationIssue


class EvidenceKind(str, Enum):
    FILE = "FILE"
    SYMBOL = "SYMBOL"            # class / function / method definition
    ROUTE = "ROUTE"              # HTTP route / controller action
    SQL_OBJECT = "SQL_OBJECT"    # table / view / stored procedure / function
    CONFIG = "CONFIG"
    DOC = "DOC"
    TEST = "TEST"


class Evidence(Strict):
    """A fact about the project produced by code (never by a model). Ids are only valid within one gap report."""
    id: str                      # E-001
    kind: EvidenceKind
    path: str                    # repo-relative, forward slashes
    line: int                    # 1-based; 0 = whole file
    name: str                    # symbol / route / sql object name, or file name
    excerpt: str                 # a few lines of real text from the file
    revision: str                # short sha256 of the file content when read
    matched_terms: list[str]


class TechStack(Strict):
    name: str                    # "ASP.NET Core", "React", "SQL Server (T-SQL)"
    evidence: str                # "TLEDMS.API/TLEDMS.API.csproj: Microsoft.AspNetCore.App"


class ProjectProfile(Strict):
    """Deterministic snapshot of an existing project (or an empty one in new-project mode)."""
    mode: str                    # "existing" | "new"
    root: str
    revision: str                # git HEAD if available, else hash over indexed file hashes
    file_count: int
    languages: dict[str, int]    # language -> file count
    tech_stack: list[TechStack]
    entry_points: list[str]
    modules: list[str]           # top-level source directories / projects
    test_locations: list[str]
    symbol_count: int
    route_count: int
    sql_object_count: int
    warnings: list[str] = []


class ImpactArea(str, Enum):
    UI = "UI"
    FRONTEND = "FRONTEND"
    BACKEND = "BACKEND"
    API = "API"
    DATABASE = "DATABASE"
    STORED_PROCEDURE = "STORED_PROCEDURE"
    DATA_MIGRATION = "DATA_MIGRATION"
    BUSINESS_LOGIC = "BUSINESS_LOGIC"
    WORKFLOW = "WORKFLOW"
    INTEGRATION = "INTEGRATION"
    AUTHENTICATION = "AUTHENTICATION"
    AUTHORIZATION = "AUTHORIZATION"
    NOTIFICATIONS = "NOTIFICATIONS"
    REPORTING = "REPORTING"
    ANALYTICS = "ANALYTICS"
    TESTING = "TESTING"
    DEPLOYMENT = "DEPLOYMENT"
    MONITORING = "MONITORING"
    PERFORMANCE = "PERFORMANCE"
    SECURITY = "SECURITY"
    OTHER = "OTHER"


class ImpactItem(Strict):
    area: ImpactArea
    component: str
    reason: str
    evidence_ids: list[str]
    severity: Level
    regression_risk: Level
    required_modification: str
    validation_approach: str


class GapFinding(Strict):
    requirement_key: str
    classification: Classification
    rationale: str
    evidence_ids: list[str]           # must reference Evidence ids supplied to the model
    existing_components: list[str]
    required_changes: list[str]
    impacts: list[ImpactItem]
    confidence: Confidence
    open_questions: list[str]


class GapAnalysis(Strict):
    """Structure the Analyst returns for gap & impact analysis."""
    summary: str
    findings: list[GapFinding]
    cross_cutting_impacts: list[ImpactItem]
    architecture_notes: list[str]     # for new projects: recommended architecture; for existing: fit / concerns


class GapReport(Strict):
    run_id: str
    version: int
    requirement_set_version: int
    profile: ProjectProfile
    evidence: list[Evidence]
    searches: dict[str, list[str]]    # requirement key -> search terms actually run (proof of search for NEW)
    analysis: GapAnalysis
    issues: list[ValidationIssue]
