"""Requester liaison: the sub-agents behind the Requester API (v1) that let other teams' users, apps and agents talk to
POA in both directions.

  intake-gateway        authenticates the client, validates and de-duplicates the request, starts the run
  deliverables-selector asks which outputs the requester wants and records the choice
  question-composer     turns every point where the pipeline waits for a human into a typed question
  answer-interpreter    validates answers against the question's schema (or reads free text with a model) and routes
                        them to the right pipeline action; asks back when a reply is unclear
  output-packager       assembles the requested outputs as structured JSON
  design-image-renderer renders and stores PNG screenshots of UI designs (needs a browser; reports when it has none)
  webhook-dispatcher    sends signed events to the requester's callback URL, with retries and a delivery log
"""
from __future__ import annotations

REQUESTER_SUBAGENTS = [
    {"id": "intake-gateway", "name": "Intake gateway", "layer": "requester", "kind": "deterministic",
     "does": "Authenticates the API client, validates the request (size, files, callback URL), de-duplicates by "
             "idempotency key and starts a POA run tagged with the client",
     "checked_by": "Client token (constant-time compare), tenancy check on every later call, SSRF guard on callback URLs"},
    {"id": "deliverables-selector", "name": "Deliverables selector", "layer": "requester", "kind": "deterministic",
     "does": "Asks which outputs the requester needs (requirements, gap analysis, plan, design, UI images, tasks, "
             "report, cost) unless they said so at submission, and records the choice",
     "checked_by": "Answer schema (only known deliverables); `summary` is always included"},
    {"id": "question-composer", "name": "Question composer", "layer": "requester", "kind": "deterministic",
     "does": "Turns every point where the pipeline waits for a human (Gate A, Gate B, design review, blocked tasks, "
             "manual verification, intake review) into a typed question with options, an answer schema and context",
     "checked_by": "Questions are derived from stored state only, with stable ids, so they are never duplicated or stale"},
    {"id": "answer-interpreter", "name": "Answer interpreter", "layer": "requester", "kind": "deterministic + model",
     "roles": ["liaison"], "purposes": ["interpret answer"],
     "does": "Validates structured answers and routes them to the pipeline action (clarify, approve/reject plan, "
             "approve/change/reject design, retry/reassign/cancel task); reads free-text replies with a model",
     "checked_by": "The decision must be one of the question's options; low-confidence readings are asked back, "
                   "never acted on; the question must still be open (no double answers)"},
    {"id": "output-packager", "name": "Output packager", "layer": "requester", "kind": "deterministic",
     "does": "Assembles the selected outputs as structured JSON, each with ready / not_ready / not_applicable status",
     "checked_by": "Built from stored, versioned artifacts only; nothing is generated for the response"},
    {"id": "design-image-renderer", "name": "Design image renderer", "layer": "requester", "kind": "deterministic",
     "does": "Renders PNG screenshots of each design version (1440 and 390 px) in a sandboxed browser and stores them",
     "checked_by": "Network blocked while rendering; reports `unavailable` with the reason where no browser exists"},
    {"id": "webhook-dispatcher", "name": "Webhook dispatcher", "layer": "requester", "kind": "deterministic",
     "does": "POSTs signed events (question.created, request.status_changed, request.completed) to the callback URL",
     "checked_by": "HMAC-SHA256 signature over timestamp + body; up to 5 attempts; every attempt is logged"},
]
