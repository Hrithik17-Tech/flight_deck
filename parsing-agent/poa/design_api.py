"""Design review API (registered from server.create_app). Previews are read from the store, so they work on serverless
hosts too, and are served with a CSP that forbids every network request and external resource. The dashboard shows
them only in <iframe sandbox="allow-scripts"> (no allow-same-origin): an opaque origin with no cookies, no POA API,
no storage and no navigation of the parent."""
from __future__ import annotations

from fastapi import Body, FastAPI, Header, HTTPException
from fastapi.responses import HTMLResponse

from .contracts import Decision, DecisionKind, TaskContract, TaskType

PREVIEW_CSP = ("default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; "
               "media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; "
               "sandbox allow-scripts")
MAX_FEEDBACK_CHARS = 8000


def _status(dv, versions, approved_n, decisions) -> str:
    """Display status of one version: approval and change requests come from decisions; a newer version supersedes."""
    if approved_n == dv.version:
        return "APPROVED"
    mine = [d for d in decisions if d.subject == f"design:{dv.task_key}@v{dv.version}"]
    if any(d.kind == DecisionKind.REJECTED for d in mine):
        return "REJECTED"
    if any(d.kind == DecisionKind.CHANGES_REQUESTED for d in mine):
        return "CHANGES_REQUESTED"
    if dv.status == "CHECKS_FAILED":                   # replaced automatically because its checks failed
        return "CHECKS_FAILED"
    if dv.version < versions[-1].version:
        return "SUPERSEDED"
    return dv.status


def designs_payload(p, rid: str) -> list[dict]:
    decisions = p.store.get_all(rid, "decision", Decision)
    rows_by = {t["key"]: t for t in p.store.tasks(rid)}
    out = []
    for t in p.store.tasks(rid):
        c = p.store.get(rid, f"contract:{t['key']}", TaskContract, version=t["contract_version"] or None)
        if not c or c.type != TaskType.UI_DESIGN:
            continue
        versions = p.design_versions(rid, t["key"])
        appr = p.approved_design(rid, t["key"])
        approved_n = appr[0].version if appr else None
        rows = []
        for dv in versions:
            spec = dv.output.model_dump(mode="json", exclude={"preview_html"})
            rows.append({"version": dv.version, "parent_version": dv.parent_version, "status": _status(dv, versions, approved_n, decisions),
                         "created_at": dv.created_at, "feedback": dv.feedback, "spec": spec, "checks": [c.model_dump() for c in dv.checks],
                         "issues": [i.model_dump(mode="json") for i in dv.issues], "regenerations": dv.regenerations,
                         "preview_sha256": dv.preview_sha256, "spec_sha256": dv.spec_sha256,
                         "preview_url": f"/api/runs/{rid}/designs/{t['key']}/v{dv.version}/preview",
                         "decisions": [d.model_dump(mode="json") for d in decisions if d.subject == f"design:{t['key']}@v{dv.version}"]})
        out.append({"task_key": t["key"], "title": c.title, "objective": c.objective, "state": t["state"],
                    "requirement_keys": c.parent_requirement_keys, "versions": rows,
                    "approved": {"version": approved_n, "by": appr[1].actor, "at": appr[1].created_at} if appr else None,
                    "awaiting_review": bool(rows) and rows[-1]["status"] == "IN_REVIEW" and t["state"] == "VERIFICATION_PENDING",
                    "generating": t["state"] in ("READY", "DISPATCHED", "RUNNING", "RETRYING", "COMPLETED"),
                    "waiting_for": [{"key": k.split(":")[-1], "state": rows_by.get(k.split(":")[-1], {}).get("state", "?")}
                                    for k in c.dependencies if rows_by.get(k.split(":")[-1], {}).get("state") != "VERIFIED"],
                    "max_iterations": p.policy.design_max_iterations})
    return out


def register(app: FastAPI, p, actor, guard, kick) -> None:
    @app.get("/api/runs/{rid}/designs")
    def designs(rid: str):
        try:
            p.store.run(rid)
        except Exception:
            raise HTTPException(404, "run not found")
        return designs_payload(p, rid)

    @app.get("/api/runs/{rid}/designs/{key}/v{n}/preview", response_class=HTMLResponse)
    def preview(rid: str, key: str, n: int):
        dv = next((x for x in p.design_versions(rid, key) if x.version == n), None)
        if dv is None:
            raise HTTPException(404, "design version not found")
        return HTMLResponse(dv.output.preview_html, headers={
            "Content-Security-Policy": PREVIEW_CSP, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
            "Cache-Control": "no-store", "Cross-Origin-Resource-Policy": "same-origin"})

    @app.post("/api/runs/{rid}/designs/{key}/feedback")
    def feedback(rid: str, key: str, body: dict = Body(...), x_poa_actor: str | None = Header(None)):
        text = str(body.get("text", ""))[:MAX_FEEDBACK_CHARS]
        regions = [str(r)[:80] for r in (body.get("regions") or [])][:10]
        n = guard(p.request_design_changes, rid, key, text, actor(x_poa_actor), str(body.get("scope", "auto")), regions)
        kick(rid)
        return {"ok": True, "feedback_on_version": n}

    @app.post("/api/runs/{rid}/designs/{key}/reject")
    def reject(rid: str, key: str, body: dict = Body(...), x_poa_actor: str | None = Header(None)):
        guard(p.reject_design, rid, key, actor(x_poa_actor), str(body.get("reason", ""))[:2000])
        kick(rid)
        return {"ok": True}
