"""Requester API (v1) contracts: what an external requester (another team's user, app or agent) sends to POA, the
questions POA asks back, the answers it accepts, and the structured outputs it returns. Every model is part of the
public API: add fields, never rename or remove them."""
from __future__ import annotations

from enum import Enum
from typing import Any

from pydantic import BaseModel, Field


class Deliverable(str, Enum):
    """What a requester can ask POA to return. `summary` is always included."""
    SUMMARY = "summary"                       # status, timeline, counts, links
    REQUIREMENTS = "requirements"             # structured requirements with acceptance criteria and source quotes
    CLARIFICATIONS = "clarifications"         # questions POA asked and the answers given
    GAP_ANALYSIS = "gap_analysis"             # NEW / EXISTING / EXTEND … per requirement, with code evidence and impact
    PLAN = "plan"                             # solution design + task DAG with contracts, risks and agent assignments
    DESIGN = "design"                         # UI/UX designs: spec, versions, approval, preview links
    UI_IMAGES = "ui_images"                   # PNG screenshots of the UI designs (desktop + mobile)
    TASKS = "tasks"                           # task states, agent results and independent verification
    REPORT = "report"                         # the full markdown run report
    COST = "cost"                             # model calls, tokens and spend


DELIVERABLE_HELP = {
    Deliverable.SUMMARY: "Status, timeline and counts (always included)",
    Deliverable.REQUIREMENTS: "The requirements POA understood, with acceptance criteria and verbatim source quotes",
    Deliverable.CLARIFICATIONS: "The questions POA asked and the answers given",
    Deliverable.GAP_ANALYSIS: "Per requirement: already existing, to extend or new, with code evidence and impact",
    Deliverable.PLAN: "Solution design and the task plan (dependencies, risks, which agent does what)",
    Deliverable.DESIGN: "UI/UX designs: specification, versions, approval and interactive preview links",
    Deliverable.UI_IMAGES: "Screenshots (PNG) of every UI design version at desktop and mobile width",
    Deliverable.TASKS: "Every task's state, the agent's result and POA's independent verification",
    Deliverable.REPORT: "The complete run report (markdown)",
    Deliverable.COST: "Model calls, tokens and spend",
}


class RequestFile(BaseModel):
    filename: str
    content_base64: str


class SubmitRequest(BaseModel):
    """POST /v1/requests"""
    title: str = Field(..., min_length=1, max_length=200)
    text: str = Field("", description="Requirements as free text (chat, notes, pasted BRD, transcript)")
    data: Any = Field(None, description="Structured requirements as JSON (any shape)")
    files: list[RequestFile] = Field(default_factory=list, description="Documents in any supported format, base64")
    deliverables: list[Deliverable] | None = Field(
        None, description="Outputs you want. Leave empty and POA asks you (question kind `deliverables`)")
    callback_url: str | None = Field(None, description="Where POA POSTs signed events (questions, status changes)")
    external_ref: str | None = Field(None, max_length=200, description="Your own id for this request")
    requested_by: str | None = Field(None, max_length=200, description="Person or agent on whose behalf you ask")
    idempotency_key: str | None = Field(None, max_length=200, description="Same key + same client = same request")


class QuestionKind(str, Enum):
    DELIVERABLES = "deliverables"             # which outputs do you want?
    INTAKE_REVIEW = "intake_review"           # a source could not be parsed reliably: continue or cancel?
    CLARIFICATION = "clarification"           # Gate A: ambiguities / contradictions / missing information
    PLAN_APPROVAL = "plan_approval"           # Gate B: approve or reject the plan
    DESIGN_REVIEW = "design_review"           # approve a UI design version, request changes, or reject it
    BLOCKED_TASK = "blocked_task"             # a task is blocked: retry, reassign or cancel
    MANUAL_VERIFICATION = "manual_verification"  # POA cannot verify a result automatically: accept or cancel


class Question(BaseModel):
    id: str                                   # stable: the same open question always has the same id
    kind: QuestionKind
    status: str                               # open | answered | closed (no longer needed)
    prompt: str                               # human-readable question
    options: list[str]                        # allowed `decision` values ([] = free answer)
    answer_schema: dict                       # JSON schema of `answer` in POST /answers
    context: dict                             # what the requester needs to decide (items, preview links, reasons…)
    created_at: str
    subject: str = ""                         # task key / plan version the question is about


class AnswerRequest(BaseModel):
    """POST /v1/requests/{id}/answers — send `answer` (structured, per the question's answer_schema) or `text`
    (free text: POA's answer-interpreter sub-agent turns it into a structured answer, or asks you again)."""
    question_id: str
    answer: dict | None = None
    text: str | None = Field(None, max_length=8000)
    answered_by: str | None = Field(None, max_length=200)


class Message(BaseModel):
    """One entry of the two-way conversation log (GET /v1/requests/{id}/messages)."""
    id: str                                   # M-0001 …
    direction: str                            # outbound (POA -> requester) | inbound (requester -> POA)
    type: str                                 # question | answer | notice | status
    question_id: str = ""
    body: dict
    created_at: str


class AnswerIntent(BaseModel):
    """What the answer-interpreter sub-agent extracts from a free-text reply (structured model output)."""
    decision: str                             # one of the question's options, or "unclear"
    feedback: str                             # change request / reason / clarification text, "" if none
    scope: str                                # design changes: auto | POLISH | COMPONENT | WORKFLOW | REDESIGN
    regions: list[str]                        # design changes: only these parts
    agent_id: str                             # blocked task reassignment, "" if none
    confidence: float                         # 0..1
    follow_up: str                            # if unclear: the question to ask the requester back, else ""
