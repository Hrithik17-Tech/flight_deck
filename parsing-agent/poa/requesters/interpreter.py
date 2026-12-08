"""Answer interpreter sub-agent: validates an answer against its question and routes it to the pipeline action.

Structured answers ({"decision": …}) are validated against the question's options. Free text is read deterministically
first (clarification text is used as-is; deliverables by name; clear approve/reject words); only when that is
ambiguous does a model read it (role `liaison`), and a low-confidence reading is asked back instead of acted on.
Every answer is recorded in the conversation log; clarification text enters POA as a CLARIFICATION source through
Pipeline.clarify, so the injection guard and quote validation apply to it like any other source."""
from __future__ import annotations

import re

from ..contracts.requester import AnswerIntent, AnswerRequest, Deliverable, Question, QuestionKind
from .liaison import add_message

SYNONYMS = {"image": "ui_images", "images": "ui_images", "screenshots": "ui_images", "screens": "ui_images",
            "ui": "ui_images", "gap": "gap_analysis", "gaps": "gap_analysis", "gap analysis": "gap_analysis",
            "requirement": "requirements", "plan": "plan", "tasks": "tasks", "designs": "design", "design": "design",
            "report": "report", "cost": "cost", "costs": "cost", "clarifications": "clarifications", "all": "*",
            "everything": "*"}
YES = re.compile(r"^\s*(approve[sd]?|yes|ok(ay)?|lgtm|looks good|ship it|go ahead|accept(ed)?|continue|proceed)\b[\s.!]*$", re.I)
NO = re.compile(r"^\s*(reject(ed)?|no|cancel|stop)\b", re.I)
INTERPRET_SYSTEM = """You read a reply that a requester sent to a question from a software delivery system and map it
to exactly one of the allowed decisions. Use "unclear" when the reply does not clearly choose one. Copy any change
request or reason into `feedback` verbatim. Never invent a decision the reply does not express. If unclear, write
in `follow_up` one short question that would resolve it."""


class AnswerError(Exception):
    pass


def parse_deliverables(text: str) -> list[str]:
    low = text.lower()
    names = {d.value for d in Deliverable}
    picked = {n for n in names if re.search(rf"\b{n.replace('_', '[ _]')}\b", low)}
    picked |= {v for k, v in SYNONYMS.items() if re.search(rf"\b{k}\b", low)}
    if "*" in picked:
        return sorted(names)
    return sorted(picked & names)


def interpret(p, rid: str, q: Question, req: AnswerRequest) -> dict:
    """Structured answer dict for the question, or raises AnswerError (with a follow-up question when possible)."""
    if req.answer:
        a = dict(req.answer)
    elif req.text and req.text.strip():
        text = req.text.strip()
        if q.kind == QuestionKind.DELIVERABLES:
            picked = parse_deliverables(text)
            if not picked:
                raise AnswerError(f"no known deliverable in the reply; choose from {q.options}")
            a = {"deliverables": picked}
        elif q.kind == QuestionKind.CLARIFICATION:
            a = {"decision": "answer", "text": text}
        elif YES.match(text) and q.options[0] in ("approve", "continue", "accept", "retry"):
            a = {"decision": q.options[0], "note": text}
        elif NO.match(text) and q.kind in (QuestionKind.PLAN_APPROVAL, QuestionKind.INTAKE_REVIEW) and len(text.split()) <= 2:
            raise AnswerError("a rejection needs feedback: what should change?")
        else:
            intent = p.llm.call(run_id=rid, role="liaison", purpose="interpret answer", system=INTERPRET_SYSTEM,
                                user=f"<question kind=\"{q.kind.value}\">{q.prompt}</question>\n<allowed_decisions>{q.options}"
                                     f"</allowed_decisions>\n<reply>{text}</reply>", output=AnswerIntent)
            if intent.decision not in q.options or intent.confidence < 0.7:
                raise AnswerError(intent.follow_up or f"Please answer with one of {q.options}.")
            a = {"decision": intent.decision, "feedback": intent.feedback or text, "scope": intent.scope or "auto",
                 "regions": intent.regions, "agent_id": intent.agent_id, "interpreted_from": text}
    else:
        raise AnswerError("send `answer` (structured) or `text`")
    if q.kind != QuestionKind.DELIVERABLES and a.get("decision") not in q.options:
        raise AnswerError(f"decision must be one of {q.options}")
    return a


def apply(p, rid: str, q: Question, a: dict, actor: str, run_locked) -> str:
    """Route the structured answer to the pipeline. Returns a short description of what POA did."""
    d = a.get("decision")
    k = q.kind
    if k == QuestionKind.DELIVERABLES:
        chosen = sorted({x if isinstance(x, str) else x.value for x in a.get("deliverables", [])} | {"summary"})
        unknown = set(chosen) - {x.value for x in Deliverable}
        if unknown:
            raise AnswerError(f"unknown deliverables {sorted(unknown)}")
        set_deliverables(p, rid, chosen)
        return f"deliverables set: {', '.join(chosen)}"
    if k == QuestionKind.INTAKE_REVIEW:
        if d == "continue":
            run_locked(p.accept_intake, rid, actor, a.get("reason") or a.get("note") or "continue (requester)")
            return "continuing with the parsed sources"
        run_locked(p.cancel_run, rid, actor, a.get("reason") or "cancelled by the requester")
        return "request cancelled"
    if k == QuestionKind.CLARIFICATION:
        if d == "proceed_with_assumptions":
            run_locked(p.accept_requirements, rid, actor, a.get("reason") or "proceed with documented assumptions")
            return "proceeding with documented assumptions"
        text = a.get("text") or "\n".join(f"{i}: {t}" for i, t in (a.get("answers") or {}).items())
        if not text.strip():
            raise AnswerError("answers are empty")
        run_locked(p.clarify, rid, text, actor)
        return "answers recorded; re-analysing"
    if k == QuestionKind.PLAN_APPROVAL:
        if d == "approve":
            invalid = p.store.run(rid)["status"] == "PLAN_INVALID"
            run_locked(p.approve_plan, rid, actor, a.get("note") or "approved by the requester", invalid)
            return "plan approved; agents start"
        fb = a.get("feedback") or a.get("note") or ""
        if not fb.strip():
            raise AnswerError("a rejection needs feedback: what should change?")
        run_locked(p.reject_plan, rid, actor, fb)
        return "plan rejected; re-planning with your feedback"
    if k == QuestionKind.DESIGN_REVIEW:
        key = q.subject.split("@")[0]
        if d == "approve":
            run_locked(p.accept_task, rid, key, actor, a.get("note") or "approved by the requester")
            return f"design {q.subject} approved; implementation can start"
        if d == "changes":
            fb = a.get("feedback") or ""
            if not fb.strip():
                raise AnswerError("describe the change you want in `feedback`")
            n = run_locked(p.request_design_changes, rid, key, fb, actor, a.get("scope") or "auto", a.get("regions") or [])
            return f"changes requested on v{n}; the design agent is preparing v{n + 1}"
        run_locked(p.reject_design, rid, key, actor, a.get("feedback") or a.get("note") or "rejected by the requester")
        return f"design {key} rejected"
    if k == QuestionKind.BLOCKED_TASK:
        key, reason = q.subject, a.get("reason") or a.get("note") or f"{d} (requester)"
        if d == "retry":
            run_locked(p.retry_task, rid, key, actor, reason)
        elif d == "reassign":
            if not a.get("agent_id"):
                raise AnswerError(f"name the agent in `agent_id`; eligible: {q.context.get('eligible_agents')}")
            run_locked(p.reassign_task, rid, key, a["agent_id"], actor, reason)
        else:
            run_locked(p.cancel_task, rid, key, actor, reason)
        return f"task {key}: {d}"
    if k == QuestionKind.MANUAL_VERIFICATION:
        key, reason = q.subject, a.get("reason") or a.get("note") or f"{d} (requester)"
        run_locked(p.accept_task if d == "accept" else p.cancel_task, rid, key, actor, reason)
        return f"task {key}: {d}"
    raise AnswerError(f"unsupported question kind {k}")


def set_deliverables(p, rid: str, chosen: list[str]) -> None:
    settings = p.settings(rid)
    settings.setdefault("requester_api", {})["deliverables"] = chosen
    p.store.put(rid, "run_settings", settings)


def record(p, rid: str, q: Question, req: AnswerRequest, accepted: bool, outcome: str, actor: str) -> None:
    add_message(p, rid, "inbound", "answer", {"accepted": accepted, "answer": req.answer, "text": req.text,
                                              "answered_by": req.answered_by or actor, "outcome": outcome}, q.id)
    add_message(p, rid, "outbound", "notice", {"question_id": q.id, "accepted": accepted, "message": outcome}, q.id)
