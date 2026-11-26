"""UI/UX Design Agent, phases P7–P9: the approved design travels to the implementation agent (bound by hash), a
deviation goes back to the design agent instead of being improvised, the built UI is checked against the design,
and approved decisions inform the next design."""
from __future__ import annotations

import json
import re
from types import SimpleNamespace

import pytest

from poa.contracts import (CheckResult, Decision, DecisionKind, TaskContract, Verification, VerificationStatus)
from poa.design_compliance import added_dependencies, apply_design_compliance
from poa.render import render_file
from poa.verify import VerifyInput, verifier_prompt

from test_design_flow import designer_output, make_design_pipeline, to_contracts
from test_execution import executor


def _approved_run(tmp_path, designer=None, exec_fn=None):
    p, fake = make_design_pipeline(tmp_path, designer or (lambda r: designer_output()))
    if exec_fn:
        fake.responders["executor"] = exec_fn
    rid = to_contracts(p)
    p.run_until_idle(rid)
    p.accept_task(rid, "T-01", "alice", "ship it")
    return p, rid


def test_ui_task_receives_the_approved_handoff(tmp_path):
    p, rid = _approved_run(tmp_path)
    p.run_until_idle(rid)
    c = p.store.get(rid, "contract:T-02", TaskContract)
    h = c.design_handoff
    dv = p.design_versions(rid, "T-01")[-1]
    assert h and h.design_task == "T-01" and h.version == dv.version and h.preview_sha256 == dv.preview_sha256
    assert h.approved_by == "alice" and "source of truth" in h.instructions[0] and h.states
    assert any(a.id == "TAC-DESIGN" for a in c.acceptance_criteria)
    assert p.store.get(rid, "contract:T-03", TaskContract).design_handoff is None      # testing task: no UI work
    prompt = verifier_prompt(VerifyInput(contract=c, result=SimpleNamespace(
        status=SimpleNamespace(value="SUCCESS"), summary="", acceptance_criteria=[], tests_performed=[]),
        workspace=tmp_path, diff=SimpleNamespace(patch="", files=[]), test_command=""), "")
    assert '"approved_design"' in prompt and "T-01 v1 approved by alice" in prompt


def test_forged_or_mismatched_approval_is_never_built(tmp_path):
    p, fake = make_design_pipeline(tmp_path, lambda r: designer_output())
    rid = to_contracts(p)
    p.run_until_idle(rid)
    p._decide(rid, "design:T-01@v1", DecisionKind.APPROVED, "mallory", "approved without the hashes")
    c = p.store.get(rid, "contract:T-02", TaskContract)
    with pytest.raises(Exception, match="hash mismatch"):
        p._with_design_context(rid, "T-02", c)


def test_deviation_returns_to_the_design_agent_and_resumes_after_reapproval(tmp_path):
    calls = {"exec": 0, "design": 0}
    normal = executor()

    def exec_fn(req):
        if "Build HR leave queue" in req.user and calls["exec"] == 0:
            calls["exec"] += 1
            return {"status": "BLOCKED", "summary": "cannot build", "files": [], "criteria": [], "assumptions": [], "issues": [],
                    "blockers": ["The approved inline row editing needs a PATCH API that the architecture forbids; "
                                 "propose a details drawer instead"], "failure_category": "SPECIFICATION"}
        return normal(req)

    def designer(r):
        calls["design"] += 1
        return designer_output() if calls["design"] == 1 else designer_output(
            level="COMPONENT", changes=["Replaced inline editing with a details drawer"])
    p, rid = _approved_run(tmp_path, designer, exec_fn)
    p.run_until_idle(rid)
    t1, t2 = p.store.task(f"{rid}:T-01"), p.store.task(f"{rid}:T-02")
    assert t2["state"] == "BLOCKED" and p.settings(rid)["design_waits"] == {"T-02": "T-01"}
    assert t1["state"] == "VERIFICATION_PENDING"                          # reopened -> v2 generated -> awaiting review
    vs = p.design_versions(rid, "T-01")
    assert [v.version for v in vs] == [1, 2]
    dc = p.store.get(rid, "contract:T-01", TaskContract)
    assert "cannot follow approved v1" in dc.previous_attempts[-1] and "PATCH API" in dc.previous_attempts[-1]
    subj = {(d.subject, d.kind, d.actor) for d in p.store.get_all(rid, "decision", Decision)}
    assert ("design:T-01@v1", DecisionKind.CHANGES_REQUESTED, "llm-standin") in subj

    p.accept_task(rid, "T-01", "alice", "drawer is fine")                   # a NEW approval, for v2
    assert p.store.task(f"{rid}:T-02")["state"] == "READY"
    assert not [f for f in p.failures(rid) if f.task_key == "T-02" and f.status in ("RECOVERING", "ESCALATED")]
    p.run_until_idle(rid)
    assert p.store.get(rid, "contract:T-02", TaskContract).design_handoff.version == 2
    assert p.store.task(f"{rid}:T-02")["state"] == "VERIFIED"


def test_approved_decisions_inform_the_next_design(tmp_path):
    p, rid = _approved_run(tmp_path, lambda r: designer_output(locked=["Approve needs a confirmation step"]))
    rid2 = to_contracts(p)                                                  # same project, a new run
    p.run_until_idle(rid2)
    c = p.store.get(rid2, "contract:T-01", TaskContract)
    assert any("Approve needs a confirmation step" in x and "user-confirmed" in x for x in c.constraints)


# ------------------------------------------------------------------ P8 compliance checks
PATCH = """diff --git a/package.json b/package.json
--- a/package.json
+++ b/package.json
@@ -3,2 +3,4 @@
   "dependencies": {
+    "gsap": "^3.12.5",
+    "lucide": "^0.400.0",
     "react": "^18.3.1"
diff --git a/web/app.css b/web/app.css
--- a/web/app.css
+++ b/web/app.css
@@ -1 +1,2 @@
+.queue { color: #ff00aa; background: var(--surface); }
"""


def _contract_with_handoff(p, rid):
    p.run_until_idle(rid)
    return p.store.get(rid, "contract:T-02", TaskContract)


def test_unapproved_dependency_fails_design_compliance(tmp_path):
    p, rid = _approved_run(tmp_path, lambda r: designer_output(deps=[{"id": "lucide", "justification": "icons"}]))
    c = _contract_with_handoff(p, rid)
    assert added_dependencies(PATCH) == ["gsap", "lucide"]
    v = Verification(task_id=c.task_id, contract_version=c.version, execution_id="x", status=VerificationStatus.VERIFIED,
                     checks=[CheckResult(level=1, name="tests", passed=True, detail="ok")], criteria=[], missing_evidence=[],
                     warnings=[], verifier="t")
    out = apply_design_compliance(v, c, tmp_path, SimpleNamespace(patch=PATCH, files=["package.json", "web/app.css"]))
    by = {x.name: x for x in out.checks}
    assert out.status == VerificationStatus.FAILED_VERIFICATION
    assert not by["design_dependencies"].passed and "gsap" in by["design_dependencies"].detail and "lucide" not in by["design_dependencies"].detail
    assert any("#ff00aa" in w for w in out.warnings)                       # off-token colour is reported
    assert any("NOT_TESTED" in w for w in out.warnings)                    # no static page changed: honest, not "passed"


def test_rendered_compliance_of_a_changed_static_page(tmp_path):
    ws = tmp_path / "ws"
    (ws / "web").mkdir(parents=True)
    (ws / "web" / "styles.css").write_text("main{padding:16px} button:focus-visible{outline:2px solid}", encoding="utf-8")
    (ws / "web" / "ok.html").write_text('<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head>'
                                        '<body><main><h1>Queue</h1><label>Search <input></label></main></body></html>', encoding="utf-8")
    (ws / "web" / "wide.html").write_text('<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head>'
                                          '<body><main><h1>Q</h1><div style="width:1600px">x</div><input></main></body></html>', encoding="utf-8")
    ok = {c.name: c for c in render_file(ws, "web/ok.html", widths=(390,)).checks}
    if all(c.status == "NOT_TESTED" for c in ok.values()):
        pytest.skip("no browser available")
    assert ok["renders_without_errors"].status == "PASS" and ok["no_horizontal_overflow"].status == "PASS"
    assert ok["accessibility_basics"].status == "PASS"                     # the local stylesheet loaded (focus rule)
    wide = {c.name: c for c in render_file(ws, "web/wide.html", widths=(390,)).checks}
    assert wide["no_horizontal_overflow"].status == "FAIL" and wide["accessibility_basics"].status == "FAIL"
    assert render_file(ws, "../outside.html").checks[0].status == "NOT_TESTED"   # never leaves the workspace


def test_design_review_works_without_git_or_persistent_disk(tmp_path, monkeypatch):
    """Serverless hosts (Vercel) have no git binary and no persistent disk: the read-only design agent needs neither."""
    import shutil
    import poa.engine.workspace as wsmod
    monkeypatch.setattr(wsmod, "GIT", ["git-binary-that-does-not-exist"])
    monkeypatch.setenv("POA_SERVERLESS", "1")
    calls = []

    def designer(r):
        calls.append(r)
        return designer_output() if len(calls) == 1 else designer_output(level="POLISH", changes=["Tighter table"])
    p, _ = make_design_pipeline(tmp_path, designer)
    for a in p.agents:                                                # as poa.cli.build() does on serverless hosts
        if a.adapter.type in ("llm", "handoff"):
            a.available = False
    rid = to_contracts(p)
    p.run_until_idle(rid)
    assert p.store.task(f"{rid}:T-01")["state"] == "VERIFICATION_PENDING"
    shutil.rmtree(tmp_path / "designs")                               # a fresh function instance: scratch disk is empty
    p.request_design_changes(rid, "T-01", "Make the table tighter", "alice", scope="POLISH")
    p.run_until_idle(rid)
    assert '<previous_version number="1"' in calls[-1].user            # the base came from the store, not the disk
    assert [v.version for v in p.design_versions(rid, "T-01")] == [1, 2]
    p.accept_task(rid, "T-01", "alice", "ok")
    assert p.store.task(f"{rid}:T-01")["state"] == "VERIFIED"           # no git commit/merge for a read-only agent
    assert p.store.get(rid, "contract:T-01", TaskContract).execution_mode == "read_only"


def test_serverless_step_runs_at_most_one_design(tmp_path, monkeypatch):
    """Vercel kills a function after maxDuration: one in-process design job per step, the others wait for the next."""
    from conftest import task
    from test_design_flow import ALL_ACS, REQS
    import poa.engine.workspace as wsmod
    monkeypatch.setattr(wsmod, "GIT", ["git-binary-that-does-not-exist"])
    monkeypatch.setenv("POA_SERVERLESS", "1")
    p, fake = make_design_pipeline(tmp_path, lambda r: designer_output())
    plan = fake.responders["planner"](None)
    plan["tasks"] = [task("T-01", "Design queue", "UI_DESIGN", ["R-001", "R-003"], caps=("design.ui",)),
                     task("T-04", "Design form", "UI_DESIGN", ["R-002", "R-004"], caps=("design.ui",)),
                     task("T-02", "Build", "UI_DEVELOPMENT", REQS, deps=["T-01", "T-04"], covers=ALL_ACS, caps=("ui.web",)),
                     task("T-03", "Prove balance", "TESTING", ["R-002"], covers=["R-002/AC-1"], caps=("tests.python",))]
    fake.responders["planner"] = lambda r: plan
    for a in p.agents:
        if a.adapter.type in ("llm", "handoff"):
            a.available = False
    rid = to_contracts(p)
    p.tick(rid)
    states = {k: p.store.task(f"{rid}:{k}")["state"] for k in ("T-01", "T-04")}
    assert sorted(states.values()) == ["READY", "VERIFICATION_PENDING"] or sorted(states.values()) == ["COMPLETED", "READY"]
    p.tick(rid)
    p.tick(rid)
    assert all(p.store.task(f"{rid}:{k}")["state"] == "VERIFICATION_PENDING" for k in ("T-01", "T-04"))
