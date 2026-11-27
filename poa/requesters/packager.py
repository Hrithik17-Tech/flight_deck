"""Output packager + design image renderer sub-agents. Outputs are assembled from stored, versioned artifacts only, each
section with a status: ready | not_ready (the pipeline has not produced it yet) | not_applicable | unavailable."""
from __future__ import annotations

import hashlib

from ..contracts import (AgentResult, Decision, DecisionKind, GapReport, Plan, RequirementSet, TaskContract, TaskType, Verification)
from ..contracts.requester import Deliverable
from .composer import settings_of
from .liaison import messages, question_view

IMAGE_WIDTHS = (1440, 390)


def _image_kind(key: str, n: int, w: int) -> str:
    return f"design_image:{key}:v{n}:{w}"


def store_image(p, rid: str, key: str, n: int, width: int, png: bytes) -> str:
    sha = hashlib.sha256(png).hexdigest()
    p.store.put_blob(sha, f"{key}-v{n}-{width}.png", png)
    p.store.put_dict(rid, _image_kind(key, n, width), {"sha256": sha, "width": width})
    return sha


def get_image(p, rid: str, key: str, n: int, width: int, render: bool = True) -> tuple[bytes | None, str]:
    """PNG of design version n at `width`: stored if rendered before; otherwise rendered now when a browser exists."""
    rec = p._latest_dict(rid, _image_kind(key, n, width))
    if rec:
        blob = p.store.get_blob(rec["sha256"])
        if blob:
            return blob[1], "stored"
    dv = next((x for x in p.design_versions(rid, key) if x.version == n), None)
    if dv is None:
        return None, "design version not found"
    if not render:
        return None, "not rendered yet"
    from ..render import render_html
    r = render_html(dv.output.preview_html, ["default"], widths=(width,), screenshots=True)
    if not r.rendered or width not in r.screenshots:
        reason = next((c.detail for c in r.checks if c.status == "NOT_TESTED"), "renderer unavailable")
        return None, f"image rendering unavailable on this host ({reason}); open preview_url instead"
    store_image(p, rid, key, n, width, r.screenshots[width])
    return r.screenshots[width], "rendered"


def _design_section(p, rid: str, base: str, with_images: bool) -> dict:
    decisions = p.store.get_all(rid, "decision", Decision)
    tasks = []
    for row in p.store.tasks(rid):
        c = p.store.get(rid, f"contract:{row['key']}", TaskContract, version=row["contract_version"] or None)
        if not c or c.type != TaskType.UI_DESIGN:
            continue
        appr = p.approved_design(rid, row["key"])
        versions = []
        for dv in p.design_versions(rid, row["key"]):
            link = f"{base}/v1/requests/{rid}/designs/{row['key']}/v{dv.version}"
            v = {"version": dv.version, "status": "APPROVED" if appr and appr[0].version == dv.version else dv.status,
                 "created_at": dv.created_at, "feedback": dv.feedback, "change_level": dv.output.change_level.value,
                 "preview_url": f"{link}/preview", "preview_sha256": dv.preview_sha256}
            if not with_images:
                v["spec"] = dv.output.model_dump(mode="json", exclude={"preview_html"})
                v["checks"] = [x.model_dump() for x in dv.checks]
            else:
                v["images"] = [{"width": w, "url": f"{link}/image?width={w}",
                                "stored": bool(p._latest_dict(rid, _image_kind(row["key"], dv.version, w)))} for w in IMAGE_WIDTHS]
            versions.append(v)
        tasks.append({"task": row["key"], "title": c.title, "state": row["state"], "requirements": c.parent_requirement_keys,
                      "approved": {"version": appr[0].version, "by": appr[1].actor, "at": appr[1].created_at} if appr else None,
                      "versions": versions,
                      "decisions": [x.model_dump(mode="json") for x in decisions if x.subject.startswith(f"design:{row['key']}@")]})
    return tasks


def build(p, rid: str, include: set[str], base: str = "") -> dict:
    run = p.store.run(rid)
    rq = settings_of(p, rid)
    qs = question_view(p, rid, base)
    tasks = p.store.tasks(rid)
    out: dict = {"request_id": rid, "external_ref": rq.get("external_ref"), "deliverables": sorted(include),
                 "summary": {"status": "ready", "title": run["title"], "state": run["status"], "created_at": run["created_at"],
                             "updated_at": run["updated_at"], "tasks": len(tasks),
                             "tasks_verified": sum(t["state"] == "VERIFIED" for t in tasks),
                             "open_questions": [q.id for q in qs if q.status == "open"],
                             "links": {"questions": f"{base}/v1/requests/{rid}/questions",
                                       "messages": f"{base}/v1/requests/{rid}/messages"}}}
    nr = lambda why: {"status": "not_ready", "reason": why}                                         # noqa: E731
    reqs = p.store.get(rid, "requirements", RequirementSet)
    if "requirements" in include:
        if not reqs:
            out["requirements"] = nr("requirements are still being analysed")
        else:
            a = reqs.analysis
            out["requirements"] = {"status": "ready", "version": reqs.version, "business_problem": a.business_problem,
                "objectives": [{"statement": o.statement, "expected_outcome": o.expected_outcome, "confidence": o.confidence.value} for o in a.objectives],
                "requirements": [{"key": r.key, "title": r.title, "type": r.type.value, "priority": r.priority.value,
                                  "confidence": r.confidence.value, "description": r.description, "expected_behavior": r.expected_behavior,
                                  "acceptance_criteria": [{"id": c.id, "statement": c.statement} for c in r.acceptance_criteria],
                                  "business_rules": r.business_rules, "edge_cases": r.edge_cases,
                                  "source_quotes": [{"segment": q.segment_id, "quote": q.quote} for q in r.source_quotes]}
                                 for r in a.requirements],
                "assumptions": [{"id": x.id, "statement": x.statement, "risk_if_wrong": x.risk_if_wrong} for x in a.assumptions],
                "out_of_scope": a.out_of_scope}
    if "clarifications" in include:
        msgs = messages(p, rid)
        out["clarifications"] = {"status": "ready", "items": [
            {"question": q.model_dump(mode="json"),
             "answers": [m.body for m in msgs if m.direction == "inbound" and m.question_id == q.id]}
            for q in qs if q.kind.value in ("clarification", "intake_review")]}
    if "gap_analysis" in include:
        gap = p.store.get(rid, "gap", GapReport)
        if not gap:
            out["gap_analysis"] = nr("the project has not been analysed yet")
        else:
            ev = {e.id: e for e in gap.evidence}
            out["gap_analysis"] = {"status": "ready", "summary": gap.analysis.summary, "project_mode": gap.profile.mode,
                "tech_stack": [t.name for t in gap.profile.tech_stack],
                "findings": [{"requirement": f.requirement_key, "classification": f.classification.value, "confidence": f.confidence.value,
                              "rationale": f.rationale, "required_changes": f.required_changes,
                              "evidence": [{"path": ev[i].path, "line": ev[i].line, "name": ev[i].name} for i in f.evidence_ids if i in ev],
                              "impacts": [{"area": i.area.value, "component": i.component, "severity": i.severity.value,
                                           "regression_risk": i.regression_risk.value} for i in f.impacts],
                              "open_questions": f.open_questions} for f in gap.analysis.findings]}
    if "plan" in include:
        plan = p.store.get(rid, "plan", Plan)
        if not plan:
            out["plan"] = nr("the plan is not ready yet")
        else:
            appr = [d for d in p.store.get_all(rid, "decision", Decision) if d.subject == f"plan@v{plan.version}"]
            assign = {a.task_key: a for a in plan.assignments}
            out["plan"] = {"status": "ready", "version": plan.version,
                "approval": appr[-1].kind.value if appr else ("PENDING" if run["status"] in ("AWAITING_PLAN_APPROVAL", "PLAN_INVALID") else None),
                "solution": plan.draft.solution.model_dump(mode="json"), "waves": plan.waves,
                "tasks": [{"key": t.key, "title": t.title, "type": t.type.value, "objective": t.objective, "requirements": t.requirement_keys,
                           "depends_on": t.depends_on, "risk": plan.task_risk[t.key].value, "agent": assign[t.key].agent_id,
                           "missing_capabilities": assign[t.key].missing_capabilities,
                           "acceptance_criteria": [{"id": c.id, "statement": c.statement, "method": c.verification_method.value}
                                                   for c in t.acceptance_criteria]} for t in plan.draft.tasks],
                "issues": [{"severity": i.severity.value, "code": i.code, "message": i.message} for i in plan.issues]}
    if "design" in include or "ui_images" in include:
        designs = _design_section(p, rid, base, with_images=False)
        if "design" in include:
            out["design"] = {"status": "ready" if designs else ("not_applicable" if p.store.get(rid, "plan", Plan) else "not_ready"),
                             "designs": designs}
        if "ui_images" in include:
            imgs = _design_section(p, rid, base, with_images=True)
            out["ui_images"] = {"status": "ready" if any(t["versions"] for t in imgs) else ("not_applicable" if designs == [] and p.store.get(rid, "plan", Plan) else "not_ready"),
                                "note": "GET an image url to receive the PNG; it is rendered on first request where a browser is available",
                                "designs": [{"task": t["task"], "title": t["title"], "versions": t["versions"]} for t in imgs]}
    if "tasks" in include:
        rows = []
        for t in tasks:
            c = p.store.get(rid, f"contract:{t['key']}", TaskContract, version=t["contract_version"] or None)
            v = p.store.get(rid, f"verification:{t['key']}", Verification)
            res = p.store.get(rid, f"result:{t['key']}", AgentResult)
            rows.append({"key": t["key"], "title": c.title if c else "", "type": c.type.value if c else "", "state": t["state"],
                         "agent": t["agent_id"], "attempts": t["attempts"],
                         "result": {"status": res.status.value, "summary": res.summary} if res else None,
                         "verification": {"status": v.status.value, "failed_checks": [x.name for x in v.checks if not x.passed]} if v else None,
                         "implements_design": f"{c.design_handoff.design_task} v{c.design_handoff.version}" if c and c.design_handoff else None})
        out["tasks"] = {"status": "ready" if rows else "not_ready", "items": rows}
    if "report" in include:
        from ..report import build_report
        out["report"] = {"status": "ready", "format": "markdown", "content": build_report(p.store, rid)}
    if "cost" in include:
        u = p.store.llm_usage(rid)
        by: dict[str, float] = {}
        for x in u:
            by[x["role"]] = round(by.get(x["role"], 0) + x["cost_usd"], 6)
        out["cost"] = {"status": "ready", "model_calls": len(u), "cost_usd": round(sum(x["cost_usd"] for x in u), 6),
                       "tokens": sum(x["input_tokens"] + x["output_tokens"] for x in u), "by_role": by}
    return out


def selected(p, rid: str) -> set[str] | None:
    d = settings_of(p, rid).get("deliverables")
    return None if d is None else set(d) | {Deliverable.SUMMARY.value}
