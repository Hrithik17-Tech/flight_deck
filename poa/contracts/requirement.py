"""Requirement understanding model (MP §4).

`RequirementAnalysis` is the exact structure the Analyst role must return (it is turned into the
structured-output JSON schema), so every field is required and has no constraints the schema
subset cannot express. `RequirementSet` is what POA stores: the analysis after deterministic
validation, plus the issues the validators raised and the version lineage.
"""
from __future__ import annotations

from .common import Confidence, Level, Priority, RequirementType, Strict, ValidationIssue


class SourceQuote(Strict):
    segment_id: str
    quote: str                    # must appear verbatim (whitespace/case-insensitive) in that segment


class Objective(Strict):
    id: str                       # OBJ-1
    statement: str
    expected_outcome: str
    confidence: Confidence
    source_quotes: list[SourceQuote]


class Criterion(Strict):
    id: str                       # AC-1 (unique within its requirement)
    statement: str                # testable, observable
    confidence: Confidence


class ExtractedRequirement(Strict):
    key: str                      # R-001
    title: str
    type: RequirementType
    description: str              # normalized, unambiguous restatement
    business_objective: str       # which objective it serves and why it exists
    user_roles: list[str]
    expected_behavior: str
    business_rules: list[str]
    constraints: list[str]
    dependencies: list[str]       # other requirement keys
    assumptions: list[str]
    edge_cases: list[str]
    error_scenarios: list[str]
    acceptance_criteria: list[Criterion]
    priority: Priority
    risk: Level
    ambiguity: Level
    confidence: Confidence
    source_quotes: list[SourceQuote]
    search_hints: list[str]       # domain terms / likely entity, table, endpoint or screen names to look for in code


class Ambiguity(Strict):
    id: str                       # AMB-1
    description: str
    question: str                 # the focused question that would resolve it
    impact: Level                 # how much the answer changes the implementation
    requirement_keys: list[str]
    source_quotes: list[SourceQuote]


class Contradiction(Strict):
    id: str                       # CON-1
    description: str
    requirement_keys: list[str]
    source_quotes: list[SourceQuote]
    resolution_question: str


class MissingInformation(Strict):
    id: str                       # MISS-1
    description: str
    why_it_matters: str
    question: str
    impact: Level


class Assumption(Strict):
    id: str                       # ASM-1
    statement: str
    basis: str                    # why it is reasonable
    requirement_keys: list[str]
    risk_if_wrong: Level


class Risk(Strict):
    id: str                       # RSK-1
    description: str
    level: Level
    mitigation: str
    requirement_keys: list[str]


class RequirementAnalysis(Strict):
    document_summary: str
    business_problem: str
    objectives: list[Objective]
    user_roles: list[str]
    requirements: list[ExtractedRequirement]
    ambiguities: list[Ambiguity]
    contradictions: list[Contradiction]
    missing_information: list[MissingInformation]
    assumptions: list[Assumption]
    risks: list[Risk]
    out_of_scope: list[str]       # exclusions stated by the source


class RemovedRequirement(Strict):
    key: str
    reason: str
    source_quotes: list[SourceQuote]


class RequirementDelta(Strict):
    """What a change request changes (Analyst, change mode). POA merges it into the previous version."""
    change_summary: str
    modified: list[ExtractedRequirement]   # full new version of an EXISTING key
    added: list[ExtractedRequirement]
    removed: list[RemovedRequirement]
    ambiguities: list[Ambiguity]           # about the change only
    contradictions: list[Contradiction]
    missing_information: list[MissingInformation]
    assumptions: list[Assumption]
    risks: list[Risk]


class RequirementSet(Strict):
    run_id: str
    version: int
    based_on_version: int | None  # previous version this one revises (requirement change, MP §17)
    source_document_ids: list[str]
    analysis: RequirementAnalysis
    issues: list[ValidationIssue]
    clarification_needed: bool
    clarification_reasons: list[str]
