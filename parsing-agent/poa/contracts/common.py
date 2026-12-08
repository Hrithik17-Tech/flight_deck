"""Shared vocabulary. Every enum value here is part of a persisted contract: never rename, only add."""
from __future__ import annotations

from enum import Enum

from pydantic import BaseModel, ConfigDict


class Strict(BaseModel):
    """Base for every contract: unknown fields are rejected, not silently dropped."""
    model_config = ConfigDict(extra="forbid", use_enum_values=False)


class Confidence(str, Enum):
    CONFIRMED = "CONFIRMED"        # explicitly stated and supported by a verbatim source quote
    IMPLIED = "IMPLIED"            # reasonably inferred from context
    SPECULATIVE = "SPECULATIVE"    # hypothesis that needs validation
    CONTRADICTED = "CONTRADICTED"  # conflicting information exists


class RequirementType(str, Enum):
    FUNCTIONAL = "FUNCTIONAL"
    NON_FUNCTIONAL = "NON_FUNCTIONAL"
    BUSINESS_RULE = "BUSINESS_RULE"
    CONSTRAINT = "CONSTRAINT"
    DATA = "DATA"
    INTEGRATION = "INTEGRATION"
    UI = "UI"
    API = "API"
    SECURITY = "SECURITY"
    COMPLIANCE = "COMPLIANCE"
    REPORTING = "REPORTING"
    OPERATIONAL = "OPERATIONAL"


class Priority(str, Enum):
    MUST = "MUST"
    SHOULD = "SHOULD"
    COULD = "COULD"
    WONT = "WONT"
    UNKNOWN = "UNKNOWN"


class Level(str, Enum):
    """Used for risk, impact, severity and ambiguity level."""
    LOW = "LOW"
    MEDIUM = "MEDIUM"
    HIGH = "HIGH"
    CRITICAL = "CRITICAL"


LEVEL_ORDER = [Level.LOW, Level.MEDIUM, Level.HIGH, Level.CRITICAL]


def max_level(*levels: Level) -> Level:
    return max(levels, key=LEVEL_ORDER.index)


class Classification(str, Enum):
    EXISTING = "EXISTING"   # already implemented, satisfies the requirement
    REUSE = "REUSE"         # existing functionality reusable without significant change
    EXTEND = "EXTEND"       # existing functionality needs modification
    NEW = "NEW"             # must be built
    CONFLICT = "CONFLICT"   # conflicts with existing functionality / architecture / another requirement
    UNKNOWN = "UNKNOWN"     # insufficient evidence


# Classifications that assert something about the existing code base and therefore need code evidence.
EVIDENCE_REQUIRED = {Classification.EXISTING, Classification.REUSE, Classification.EXTEND, Classification.CONFLICT}


class TaskType(str, Enum):
    RESEARCH = "RESEARCH"
    CODE_ANALYSIS = "CODE_ANALYSIS"
    REQUIREMENT_ANALYSIS = "REQUIREMENT_ANALYSIS"
    ARCHITECTURE_DESIGN = "ARCHITECTURE_DESIGN"
    UI_DEVELOPMENT = "UI_DEVELOPMENT"
    BACKEND_DEVELOPMENT = "BACKEND_DEVELOPMENT"
    API_DEVELOPMENT = "API_DEVELOPMENT"
    DATABASE_DEVELOPMENT = "DATABASE_DEVELOPMENT"
    DATA_MIGRATION = "DATA_MIGRATION"
    TESTING = "TESTING"
    DEBUGGING = "DEBUGGING"
    DOCUMENTATION = "DOCUMENTATION"
    SECURITY_REVIEW = "SECURITY_REVIEW"
    PERFORMANCE_OPTIMIZATION = "PERFORMANCE_OPTIMIZATION"
    INTEGRATION = "INTEGRATION"
    DEPLOYMENT = "DEPLOYMENT"
    VERIFICATION = "VERIFICATION"
    UI_DESIGN = "UI_DESIGN"                   # UI/UX design + preview; approved by a human before UI_DEVELOPMENT starts


class TaskState(str, Enum):
    CREATED = "CREATED"
    PLANNED = "PLANNED"
    AWAITING_APPROVAL = "AWAITING_APPROVAL"
    APPROVED = "APPROVED"
    READY = "READY"
    DISPATCHED = "DISPATCHED"
    RUNNING = "RUNNING"
    COMPLETED = "COMPLETED"
    VERIFICATION_PENDING = "VERIFICATION_PENDING"
    VERIFIED = "VERIFIED"
    FAILED = "FAILED"
    BLOCKED = "BLOCKED"
    RETRYING = "RETRYING"
    CANCELLED = "CANCELLED"
    REJECTED = "REJECTED"
    SUPERSEDED = "SUPERSEDED"


class ResultStatus(str, Enum):
    SUCCESS = "SUCCESS"
    PARTIAL_SUCCESS = "PARTIAL_SUCCESS"
    FAILED = "FAILED"
    BLOCKED = "BLOCKED"
    CANCELLED = "CANCELLED"


class VerificationStatus(str, Enum):
    VERIFIED = "VERIFIED"
    VERIFIED_WITH_WARNINGS = "VERIFIED_WITH_WARNINGS"
    PARTIALLY_VERIFIED = "PARTIALLY_VERIFIED"
    FAILED_VERIFICATION = "FAILED_VERIFICATION"
    NOT_VERIFIABLE = "NOT_VERIFIABLE"


class Provenance(str, Enum):
    USER_CONFIRMED = "USER_CONFIRMED"
    CODE_VERIFIED = "CODE_VERIFIED"
    TEST_VERIFIED = "TEST_VERIFIED"
    EXECUTION_VERIFIED = "EXECUTION_VERIFIED"
    INFERRED = "INFERRED"
    HYPOTHESIS = "HYPOTHESIS"
    SUPERSEDED = "SUPERSEDED"


AUTHORITATIVE_PROVENANCE = {Provenance.USER_CONFIRMED, Provenance.CODE_VERIFIED,
                            Provenance.TEST_VERIFIED, Provenance.EXECUTION_VERIFIED}


class Severity(str, Enum):
    """Severity of a validation issue raised by a deterministic validator."""
    INFO = "INFO"
    WARNING = "WARNING"
    ERROR = "ERROR"


class ValidationIssue(Strict):
    severity: Severity
    code: str                 # stable machine code, e.g. "QUOTE_NOT_IN_SOURCE"
    message: str
    subject: str = ""         # the id the issue is about (R-003, T-02, ...)
    action_taken: str = ""    # what the validator changed, e.g. "confidence CONFIRMED -> SPECULATIVE"
