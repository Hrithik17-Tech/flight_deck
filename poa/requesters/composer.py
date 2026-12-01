"""Question composer + deliverables selector sub-agents: every point where the pipeline waits for a human becomes a typed
question with options, an answer schema and the context needed to decide. Derived from stored state only, with
stable ids (the same open question always has the same id), so re-computing never duplicates or resurrects one."""
from __future__ import annotations

from ..contracts import (IntakeVerification, Plan, RequirementSet, TaskContract, TaskType, Verification,
                         VerificationStatus)
from ..contracts.requester import DELIVERABLE_HELP, Deliverable, Question, QuestionKind
from ..store.db import now

DECISION = lambda opts, **extra: {"type": "object", "required": ["decision"],                       # noqa: E731
                                  "properties": {"decision": {"enum": opts}, **extra}}
TEXT = {"type": "string"}


def settings_of(p, rid: str) -> dict:
    return p.settings(rid).get("requester_api") or {}


def open_questions(p, rid: str, base_url: str = "") -> list[Question]:
    run = p.store.run(rid)
    status = run["status"]
    rq = settings_of(p, rid)
    out: list[Question] = []
    q = lambda **kw: out.append(Question(status="open", created_at=now(), **kw))                     # noqa: E731

    if rq and rq.get("deliverables") is None:
        q(id="Q-deliverables", kind=QuestionKind.DELIVERABLES,
          prompt="Which outputs do you need from this request? (summary is always included)",
          options=[d.value for d in Deliverable if d != Deliverable.SUMMARY],
          answer_schema={"type": "object", "required": ["deliverables"], "properties": {
              "deliverables": {"type": "array", "items": {"enum": [d.value for d in Deliverable]}}}},
          context={"choices": {d.value: DELIVERABLE_HELP[d] for d in Deliverable}})

    if status == "INTAKE_REVIEW":
        iv = p.store.get(rid, "intake_verification", IntakeVerification)
        failed = [d for d in (iv.documents if iv else []) if d.verdict == "FAIL"]
        q(id=f"Q-intake-{rid}", kind=QuestionKind.INTAKE_REVIEW,
          prompt="POA could not verify that your documents were read completely. Continue with what was parsed, or cancel?",
          options=["continue", "cancel"], answer_schema=DECISION(["continue", "cancel"], reason=TEXT),
          context={"documents": [{"filename": d.filename, "verdict": d.verdict, "coverage": d.coverage,
                                  "problems": [c.detail for c in d.checks if c.status == "FAIL"]} for d in failed]})

    reqs = p.store.get(rid, "requirements", RequirementSet)
    if status == "AWAITING_CLARIFICATION" and reqs:
        a = reqs.analysis
        items = ([{"id": x.id, "type": "contradiction", "question": x.resolution_question, "detail": x.description} for x in a.contradictions]
                 + [{"id": x.id, "type": "ambiguity", "impact": x.impact.value, "question": x.question, "detail": x.description} for x in a.ambiguities]
                 + [{"id": x.id, "type": "missing", "impact": x.impact.value, "question": x.question, "detail": x.description} for x in a.missing_information])
        # A data-subject rights request (DPDP) is handled by a person at POA, never by the requester: it is not shown
        # to them, and while it blocks Gate A the requester cannot override the gate with "proceed".
        rights = [r for r in reqs.clarification_reasons if "DPDP_RIGHTS_REQUEST" in r]
        visible = [r for r in reqs.clarification_reasons if "DPDP_RIGHTS_REQUEST" not in r]
        opts = ["answer"] if rights else ["answer", "proceed_with_assumptions"]
        if items or visible:
            q(id=f"Q-clarify-r{reqs.version}", kind=QuestionKind.CLARIFICATION,
              prompt="Before planning, POA needs answers to these questions. Answer per item id"
                     + (" (a data-rights matter is being handled by the POA team)." if rights else ", or proceed with documented assumptions."),
              options=opts,
              answer_schema=DECISION(opts, answers={"type": "object", "additionalProperties": TEXT, "description": "item id -> answer"},
                                     reason=TEXT),
              context={"items": items, "blocking_reasons": visible, "handled_by_poa": bool(rights)},
              subject=f"requirements@v{reqs.version}")

    plan = p.store.get(rid, "plan", Plan)
    if status in ("AWAITING_PLAN_APPROVAL", "PLAN_INVALID") and plan:
        q(id=f"Q-plan-v{plan.version}", kind=QuestionKind.PLAN_APPROVAL,
          prompt=("The plan failed validation. Approve it despite the issues, or reject it with feedback." if status == "PLAN_INVALID"
                  else "Approve this plan so the agents can start, or reject it with feedback for re-planning."),
          options=["approve", "reject"], answer_schema=DECISION(["approve", "reject"], feedback=TEXT, note=TEXT),
          context={"solution": plan.draft.solution.summary, "approval_reasons": plan.approval_reasons,
                   "issues": [i.message for i in plan.issues if i.severity.value != "INFO"],
                   "tasks": [{"key": t.key, "title": t.title, "type": t.type.value, "risk": plan.task_risk[t.key].value,
                              "depends_on": t.depends_on} for t in plan.draft.tasks]},
          subject=f"plan@v{plan.version}")

    for row in p.store.tasks(rid):
        c = p.store.get(rid, f"contract:{row['key']}", TaskContract, version=row["contract_version"] or None)
        if not c:
            continue
        if c.type == TaskType.UI_DESIGN and row["state"] == "VERIFICATION_PENDING":
            versions = p.design_versions(rid, row["key"])
            if versions and versions[-1].status == "IN_REVIEW":
                dv = versions[-1]
                link = f"{base_url}/v1/requests/{rid}/designs/{row['key']}/v{dv.version}"
                q(id=f"Q-design-{row['key']}-v{dv.version}", kind=QuestionKind.DESIGN_REVIEW,
                  prompt=f"Review UI design {row['key']} version {dv.version}: approve it, request changes, or reject it. "
                         "Nothing is built until a version is approved.",
                  options=["approve", "changes", "reject"],
                  answer_schema=DECISION(["approve", "changes", "reject"], feedback=TEXT,
                                         scope={"enum": ["auto", "POLISH", "COMPONENT", "WORKFLOW", "REDESIGN"]},
                                         regions={"type": "array", "items": TEXT}, note=TEXT),
                  context={"title": c.title, "objective": dv.output.summary.objective, "version": dv.version,
                           "key_decisions": dv.output.summary.key_decisions, "changes_from_previous": dv.output.changes_from_previous,
                           "states": [s.name for s in dv.output.states], "limitations": dv.output.limitations,
                           "preview_url": f"{link}/preview", "image_urls": {w: f"{link}/image?width={w}" for w in (1440, 390)},
                           "checks": [{"name": x.name, "status": x.status} for x in dv.checks if x.status != "PASS"]},
                  subject=f"{row['key']}@v{dv.version}")
        if row["state"] == "BLOCKED":
            reason = next((f.root_cause for f in reversed(p.failures(rid)) if f.task_key == row["key"]), "") or "no agent available"
            q(id=f"Q-blocked-{row['key']}-a{row['attempts']}-c{row['contract_version']}", kind=QuestionKind.BLOCKED_TASK,
              prompt=f"Task {row['key']} ({c.title}) is blocked. Retry it, reassign it to another agent, or cancel it?",
              options=["retry", "reassign", "cancel"],
              answer_schema=DECISION(["retry", "reassign", "cancel"], agent_id=TEXT, reason=TEXT),
              context={"title": c.title, "type": c.type.value, "agent": row["agent_id"], "reason": reason,
                       "eligible_agents": [a.id for a in p.agents if a.available and (c.type in a.supported_task_types or "*" in a.capabilities)]},
              subject=row["key"])
        ver = p.store.get(rid, f"verification:{row['key']}", Verification)
        if c.type != TaskType.UI_DESIGN and row["state"] == "VERIFICATION_PENDING" and ver \
                and ver.status == VerificationStatus.NOT_VERIFIABLE:
            q(id=f"Q-verify-{row['key']}-c{row['contract_version']}", kind=QuestionKind.MANUAL_VERIFICATION,
              prompt=f"POA cannot verify task {row['key']} ({c.title}) automatically. Did you check it? Accept or cancel.",
              options=["accept", "cancel"], answer_schema=DECISION(["accept", "cancel"], reason=TEXT),
              context={"title": c.title, "warnings": ver.warnings[:10]}, subject=row["key"])
    return out
