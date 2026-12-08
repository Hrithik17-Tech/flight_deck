"""UI/UX Design Agent, phases P4–P6: existing-UI inventory, preview generation and checks, sandboxed preview serving,
version-bound approval, iteration on feedback, and the guarantee that UI work starts only after approval."""
from __future__ import annotations

import json
import re

import pytest
from fastapi.testclient import TestClient

from poa.contracts import Decision, DecisionKind, DesignerOutput, DesignVersion
from poa.design import static_checks
from poa.design_resources import classify, load_catalog, project_stacks
from poa.intel.ui_inventory import resolves, scan_ui
from poa.llm.service import FakeBackend, LLMService, ModelConfig
from poa.pipeline import Pipeline
from poa.planning.registry import load_registry
from poa.policy.engine import load_policy
from poa.render import render_html
from poa.server import create_app
from poa.store.db import Store

from conftest import ROOT, analysis_response, gap_response, plan_response, task
from test_execution import DEMO, INPUTS, executor, verifier

ALL_ACS = ["R-001/AC-1", "R-002/AC-1", "R-003/AC-1", "R-003/AC-2", "R-004/AC-1"]
REQS = ["R-001", "R-002", "R-003", "R-004"]


def preview_html(title="Leave requests", states=("default", "empty", "error"), extra="") -> str:
    sections = "".join(f'<section data-preview-state="{s}" {"hidden" if i else ""}><p>{s} view</p></section>'
                       for i, s in enumerate(states))
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>:root{{--accent:#2a78d6}} body{{margin:0;font-family:system-ui}} .banner{{background:#fff3cd;padding:8px}}
button:focus-visible,select:focus-visible{{outline:2px solid var(--accent)}} main{{padding:16px}} table{{width:100%}}</style></head>
<body><div class="banner">Preview — simulated data, no backend <label>Preview state <select id="st">{"".join(f"<option>{s}</option>" for s in states)}</select></label></div>
<main><h1>{title}</h1>{sections}{extra}</main>
<script>document.getElementById('st').onchange=e=>document.querySelectorAll('[data-preview-state]').forEach(s=>s.hidden=s.dataset.previewState!==e.target.value);</script>
</body></html>"""


def designer_output(level="INITIAL", locked=(), changes=(), html=None, components=None, deps=()) -> dict:
    return {"summary": {"objective": "HR reviews long leave requests in one queue", "major_changes": ["New HR queue page"],
                        "key_decisions": ["Queue sorted by start date", *locked], "user_workflow": ["Open queue", "Approve"]},
            "personas": ["HR officer"], "information_architecture": "Queue page under Leave",
            "layout_regions": ["header", "filters", "table"], "responsive_behavior": ["mobile: table scrolls in its card"],
            "components": components if components is not None else
            [{"name": "HR queue table", "approach": "NEW", "existing_ref": "", "current_behavior": "", "proposed_behavior": "sortable table",
              "modifications": [], "impacted_pages": ["queue"], "regression_risk": "low"}],
            "interactions": ["approve opens confirmation"], "states": [{"name": s, "description": s} for s in ("default", "empty", "error")],
            "tokens_used": ["--accent"], "new_tokens": [], "dependencies": list(deps), "accessibility": ["labelled inputs"],
            "inspiration": ["saasframe: admin queue table"], "limitations": ["no real data volumes"],
            "change_level": level, "changed_regions": ["filters"] if level != "INITIAL" else [], "changes_from_previous": list(changes),
            "locked_decisions": list(locked), "preview_html": html or preview_html()}


def make_design_pipeline(tmp_path, designer):
    plan = {**plan_response(None), "tasks": [
        task("T-01", "Design HR leave queue", "UI_DESIGN", REQS, caps=("design.ui", "design.preview")),
        {**task("T-02", "Build HR leave queue", "UI_DEVELOPMENT", REQS, deps=["T-01"], covers=ALL_ACS, caps=("ui.web",))},
        task("T-03", "Prove existing balance check", "TESTING", ["R-002"], covers=["R-002/AC-1"], caps=("tests.python",))]}

    def analyst(r):
        return gap_response(r) if r.purpose.startswith("gap") else analysis_response(clarified='kind="CLARIFICATION"' in r.user)
    def design_aware_verifier(r):                           # also assesses TAC-DESIGN (the shared fake only knows TAC-<n>)
        out = verifier(r)
        out["criteria"] += [{"criterion_id": i, "outcome": "MET", "evidence": "matches the approved design", "notes": ""}
                            for i in set(re.findall(r'"(TAC-[A-Z]+) \(', r.user))]
        return out
    fake = FakeBackend({"analyst": analyst, "planner": lambda r: plan, "executor": executor(), "verifier": design_aware_verifier,
                        "designer": designer})
    store = Store(f"sqlite:///{(tmp_path / 'poa.db').as_posix()}")
    pol = load_policy(ROOT / "config" / "policy.toml")
    pol.design_mode = "required"
    p = Pipeline(store=store, llm=LLMService(fake, ModelConfig(), store), policy=pol,
                 agents=load_registry(ROOT / "agents"), home=tmp_path)
    for a in p.agents:
        if a.id == "llm-standin":
            a.adapter.config["self_test_rounds"] = "0"
    return p, fake


def to_contracts(p) -> str:
    """Intake -> clarification -> plan; approve only if policy asks for it (a low-risk plan is auto-approved)."""
    rid = p.start("Leave", [INPUTS / "leave-enhancements-brd.md", INPUTS / "hr-sync-meeting.vtt"], [], DEMO)
    p.advance(rid)
    p.clarify(rid, "Threshold is 5 working days.", "priya")
    p.advance(rid)
    if p.store.run(rid)["status"] == "AWAITING_PLAN_APPROVAL":
        p.approve_plan(rid, "alice", "ok")
    assert p.store.run(rid)["status"] == "CONTRACTS_ISSUED", p.store.run(rid)["status"]
    return rid


# ------------------------------------------------------------------ P4 inventory
def test_inventory_of_the_poa_dashboard_cites_real_code():
    inv = scan_ui(ROOT / "poa" / "static")
    names = {t.name for t in inv.tokens}
    assert {"--accent", "--surface", "--focus"} <= names
    assert any("dark" in s for s in inv.themes)                                  # dark theme detected
    assert {c.name for c in inv.components} >= {"card", "badge", "tabs"}
    assert {p.name for p in inv.patterns} >= {"modal", "table", "tabs", "card", "badge"}
    assert "#/runs" in {r.route for r in inv.routes}
    card = next(c for c in inv.components if c.name == "card")
    assert resolves(inv, f"{card.path}:{card.line}") and not resolves(inv, f"{card.path}:999999")
    assert inv.frameworks == ["plain HTML/CSS/JS"]


def test_inventory_of_a_backend_only_project_is_empty():
    inv = scan_ui(ROOT / "samples" / "demo-hr-portal")
    assert inv.is_empty() and scan_ui(None).warnings


# ------------------------------------------------------------------ P5 static checks
def _checks(out, inv=None, prev=None):
    inv = inv or scan_ui(None)
    rows = classify(load_catalog(), project_stacks([], []), [])
    return {c.name: c for c in static_checks(DesignerOutput.model_validate(out), inv, rows, prev)[0]}


def test_good_preview_passes_static_checks():
    c = _checks(designer_output())
    assert all(x.status == "PASS" for x in c.values()), {k: v.detail for k, v in c.items() if v.status != "PASS"}


@pytest.mark.parametrize("bad,check", [
    ('<script src="https://cdn.example.com/x.js"></script>', "self_contained"),
    ("<script>fetch('/api/runs')</script>", "no_network_or_storage_apis"),
    ("<script>window.parent.postMessage(1,'*')</script>", "no_network_or_storage_apis"),
    ('<img src="//images.example.com/a.png" alt="">', "self_contained"),
])
def test_preview_must_be_self_contained_and_offline(bad, check):
    assert _checks(designer_output(html=preview_html(extra=bad)))[check].status == "FAIL"


def test_missing_banner_state_or_fake_citation_fails():
    no_banner = preview_html().replace("Preview — simulated data, no backend", "Leave")
    assert _checks(designer_output(html=no_banner))["simulated_data_label"].status == "FAIL"
    assert _checks(designer_output(html=preview_html(states=("default",))))["states_built"].status == "WARN"   # not a model retry
    assert _checks(designer_output(html=preview_html(extra="<script>document.write('x')</script>")))["no_document_write"].status == "FAIL"
    inv = scan_ui(ROOT / "poa" / "static")
    fake_ref = [{"name": "card", "approach": "REUSE", "existing_ref": "poa/static/app.css:99999", "current_behavior": "",
                 "proposed_behavior": "", "modifications": [], "impacted_pages": [], "regression_risk": ""}]
    assert _checks(designer_output(components=fake_ref), inv)["component_evidence"].status == "FAIL"
    assert _checks(designer_output(deps=[{"id": "shadcn-ui", "justification": "nice"}]))["dependency_rule"].status == "FAIL"


def test_locked_decisions_and_scope_are_guarded():
    v1 = DesignVersion(run_id="R", task_key="T-01", version=1, parent_version=None, contract_version=1, feedback="",
                       output=DesignerOutput.model_validate(designer_output(locked=["Approve needs a confirmation"])),
                       preview_sha256="x", spec_sha256="y", checks=[], issues=[], regenerations=0, status="IN_REVIEW", created_at="")
    dropped = _checks(designer_output(level="POLISH"), prev=v1)
    assert dropped["locked_decisions_kept"].status == "FAIL"
    other = [{"name": "Totally new grid", "approach": "NEW", "existing_ref": "", "current_behavior": "", "proposed_behavior": "x",
              "modifications": [], "impacted_pages": [], "regression_risk": ""}]
    scope = _checks(designer_output(level="POLISH", locked=["Approve needs a confirmation"], components=other), prev=v1)
    assert scope["locked_decisions_kept"].status == "PASS" and scope["scope_respected"].status == "WARN"


def test_rendered_checks_never_fake_a_pass():
    r = render_html(preview_html(), ["default", "empty", "error"], widths=(1440, 390), screenshots=False)
    by = {c.name: c for c in r.checks}
    if not r.rendered:                                         # no Playwright / browser: everything NOT_TESTED
        assert all(c.status == "NOT_TESTED" for c in r.checks)
        return
    assert by["renders_without_errors"].status == "PASS" and by["no_horizontal_overflow"].status == "PASS"
    assert by["no_network_access"].status == "PASS" and by["states_present"].status == "PASS"
    wide = render_html(preview_html(extra='<div style="width:1200px">x</div><script>fetch("http://example.com")</script>'),
                       ["default"], widths=(390,), screenshots=False)
    wby = {c.name: c for c in wide.checks}
    assert wby["no_horizontal_overflow"].status == "FAIL"
    assert wby["no_network_access"].status == "FAIL" or wby["renders_without_errors"].status == "FAIL"


# ------------------------------------------------------------------ P5–P6 end to end
def test_design_review_flow_end_to_end(tmp_path):
    calls = []

    def designer(r):
        calls.append(r)
        if len(calls) == 1:
            return designer_output()
        return designer_output(level="COMPONENT", locked=["Filters sit above the table"], changes=["Moved filters above the table"])
    p, _ = make_design_pipeline(tmp_path, designer)
    rid = to_contracts(p)
    p.run_until_idle(rid)
    rows = {t["key"]: t for t in p.store.tasks(rid)}
    assert rows["T-01"]["agent_id"] == "uiux-design"
    assert rows["T-01"]["state"] == "VERIFICATION_PENDING"                 # waiting for a human, not auto-verified
    assert rows["T-02"]["state"] in ("PLANNED", "APPROVED")                 # no UI work before the design is approved
    v1 = p.design_versions(rid, "T-01")
    assert [v.version for v in v1] == [1] and v1[0].status == "IN_REVIEW"
    assert "<existing_ui>" in calls[0].user and "<design_resources>" in calls[0].user
    with pytest.raises(Exception):
        p.request_design_changes(rid, "T-01", " ", "alice")

    n = p.request_design_changes(rid, "T-01", "Move the filters above the table", "alice", scope="COMPONENT", regions=["filters"])
    assert n == 1
    p.run_until_idle(rid)
    vs = p.design_versions(rid, "T-01")
    assert [v.version for v in vs] == [1, 2] and vs[1].parent_version == 1
    assert "Move the filters above the table" in calls[-1].user and '<previous_version number="1"' in calls[-1].user
    assert p.store.task(f"{rid}:T-02")["state"] in ("PLANNED", "APPROVED")
    assert not [f for f in p.failures(rid) if f.task_key == "T-01"]        # iterating is not failing

    p.accept_task(rid, "T-01", "alice", "looks right")
    appr = p.approved_design(rid, "T-01")
    assert appr and appr[0].version == 2 and vs[1].preview_sha256 in appr[1].reason
    assert p.store.task(f"{rid}:T-01")["state"] == "VERIFIED"
    p.tick(rid)                                                                # the next orchestration step promotes T-02
    assert p.store.task(f"{rid}:T-02")["state"] in ("READY", "DISPATCHED", "VERIFICATION_PENDING", "VERIFIED", "COMPLETED")
    kinds = {(d.subject, d.kind) for d in p.store.get_all(rid, "decision", Decision)}
    assert ("design:T-01@v1", DecisionKind.CHANGES_REQUESTED) in kinds and ("design:T-01@v2", DecisionKind.APPROVED) in kinds
    assert any(k["kind"] == "design_decision" and k["provenance"] == "USER_CONFIRMED" for k in p.knowledge.list())


def test_failed_preview_checks_are_retried_not_shown(tmp_path):
    seq = [designer_output(html=preview_html(extra="<script>fetch('/x')</script>"))] * 3 + [designer_output()]

    def designer(r):
        return seq.pop(0)
    p, _ = make_design_pipeline(tmp_path, designer)
    rid = to_contracts(p)
    p.run_until_idle(rid)
    vs = p.design_versions(rid, "T-01")
    assert vs[0].status == "CHECKS_FAILED" and vs[0].regenerations == 2
    assert vs[-1].status == "IN_REVIEW"                                      # the retry with feedback fixed it


def test_preview_is_served_sandboxed_and_reviewable_over_the_api(tmp_path):
    p, _ = make_design_pipeline(tmp_path, lambda r: designer_output())
    rid = to_contracts(p)
    p.run_until_idle(rid)
    client = TestClient(create_app(p, start_worker=False))
    d = client.get(f"/api/runs/{rid}/designs").json()
    assert d[0]["task_key"] == "T-01" and d[0]["awaiting_review"] and d[0]["versions"][0]["status"] == "IN_REVIEW"
    r = client.get(d[0]["versions"][0]["preview_url"])
    csp = r.headers["content-security-policy"]
    assert r.status_code == 200 and "connect-src 'none'" in csp and "default-src 'none'" in csp and "sandbox allow-scripts" in csp
    assert "simulated data" in r.text
    assert client.get(f"/api/runs/{rid}/designs/T-01/v9/preview").status_code == 404
    assert client.post(f"/api/runs/{rid}/designs/T-01/feedback", json={"text": "Make the table compact", "scope": "POLISH"}).json()["feedback_on_version"] == 1
    assert client.post(f"/api/runs/{rid}/designs/T-01/feedback", json={"text": "again"}).status_code == 409   # nothing in review now
    js = client.get("/static/design.js").text
    assert 'sandbox="allow-scripts"' in js and "allow-same-origin" not in js.replace("no allow-same-origin", "")


def test_rejecting_a_design_blocks_the_ui_work(tmp_path):
    p, _ = make_design_pipeline(tmp_path, lambda r: designer_output())
    rid = to_contracts(p)
    p.run_until_idle(rid)
    p.reject_design(rid, "T-01", "alice", "wrong direction")
    assert p.store.task(f"{rid}:T-01")["state"] == "CANCELLED"
    assert p.store.task(f"{rid}:T-02")["state"] == "BLOCKED"
    assert ("design:T-01@v1", DecisionKind.REJECTED) in {(d.subject, d.kind) for d in p.store.get_all(rid, "decision", Decision)}


def test_previews_are_composed_with_the_design_standard(tmp_path):
    """What the user approves = designer markup + POA's preview kit + POA's chrome; hashed and served as one page."""
    from poa.design import compose_preview, strip_injected, STANDARDS
    raw = preview_html()
    composed = compose_preview(raw, "modern-saas")
    assert composed.index("poa-preview-kit") < composed.index("<style>:root")          # project/page CSS overrides the kit
    assert composed.count("poa-chrome:start") == 1 and "postMessage" not in composed      # bridge only listens
    bare = strip_injected(composed)                                       # POA's additions come out cleanly
    assert "poa-preview-kit" not in bare and "poa-chrome" not in bare and compose_preview(composed, "modern-saas") == composed
    assert "poa-preview-kit" not in compose_preview(raw, "project")
    p, _ = make_design_pipeline(tmp_path, lambda r: designer_output())
    rid = to_contracts(p)
    p.run_until_idle(rid)
    dv = p.design_versions(rid, "T-01")[-1]
    assert dv.standard == "modern-saas" and "poa-preview-kit" in dv.output.preview_html
    import hashlib
    assert dv.preview_sha256 == hashlib.sha256(dv.output.preview_html.encode()).hexdigest()   # the hash covers the kit
    req = [c for c in p.llm.backend.calls if c.role == "designer"][0]
    assert "<design_standard name=\"modern-saas\">" in req.user and "card-header" in req.user
    assert STANDARDS["modern-saas"].count("Never:") == 1


def test_missing_default_state_is_repaired_deterministically():
    from poa.design import compose_preview
    html = "<!doctype html><html><head></head><body><main><h1>x</h1></main></body></html>"
    assert 'main data-preview-state="default"' in compose_preview(html, "modern-saas")


def test_standard_protection_and_token_normalisation():
    """The designer cannot restyle the standard's components or break its colour tokens (deterministic)."""
    from poa.design import _hsl_triplet, _owned, compose_preview
    assert _hsl_triplet("51 102 255") == _hsl_triplet("#3366ff") == _hsl_triplet("rgb(51,102,255)") == "225 100% 60%"
    assert _hsl_triplet("221 83% 53%") == "221 83% 53%" and _hsl_triplet("blue") is None
    for owned in (".card", "aside.sidebar", "button.btn-outline:hover", "thead tr", "table", "body"):
        assert _owned(owned), owned
    for kept in (".leave-filters", "td.num", ".leave-row td", "main .x"):
        assert not _owned(kept), kept
    html = ('<!doctype html><html><head><style>:root{--primary: 51 102 255; --brand-x: 1 2 3; --ring: blue}'
            ' .card{border:3px solid red} .leave-filters{display:flex} @media (max-width:600px){aside.sidebar{display:block}}'
            '</style></head><body><main><h1>x</h1></main></body></html>')
    c = compose_preview(html, "modern-saas")
    assert c.startswith("<!doctype html>")                                    # nothing may precede the doctype
    own = c.split("poa-kit:end")[1].split("</style>")[0]                   # the designer's own <style> block
    assert "--primary: 225 100% 60%" in own and "--brand-x: 1 2 3" in own and "--ring" not in own
    assert "border:3px solid red" not in c and "aside.sidebar{display:block}" not in c and ".leave-filters{display:flex}" in c
    assert compose_preview(c, "modern-saas") == c
    assert "border:3px solid red" in compose_preview(html, "project")       # "project" standard: the designer's CSS rules
    checks = _checks(designer_output(html=c))
    assert checks["standard_protected"].status == "WARN"


def test_design_tab_explains_failed_checks_and_waiting(tmp_path):
    seq = [designer_output(html=preview_html(extra="<script>fetch('/x')</script>"))] * 3 + [designer_output()]
    p, _ = make_design_pipeline(tmp_path, lambda r: seq.pop(0))
    rid = to_contracts(p)
    p.run_until_idle(rid)
    from poa.design_api import designs_payload
    t = designs_payload(p, rid)[0]
    assert [v["status"] for v in t["versions"]] == ["CHECKS_FAILED", "IN_REVIEW"]
    f = [x for x in p.failures(rid) if x.task_key == "T-01"][0]
    assert "no_network_or_storage_apis" in f.detail and "NOT_TESTED" not in f.detail.split(";")[0]
    assert t["waiting_for"] == []


def test_design_metrics_on_the_agents_page(tmp_path):
    calls = []

    def designer(r):
        calls.append(r)
        return designer_output()
    p, _ = make_design_pipeline(tmp_path, designer)
    rid = to_contracts(p)
    p.run_until_idle(rid)
    p.request_design_changes(rid, "T-01", "Tighter table", "alice")
    p.run_until_idle(rid)
    p.accept_task(rid, "T-01", "alice", "ok")
    from poa import metrics
    a = next(x for x in metrics.agent_stats(p) if x["id"] == "uiux-design")
    m = a["design"]
    assert m["designs"] == 1 and m["approved"] == 1 and m["versions"] == 2
    assert m["avg_versions_to_approval"] == 2 and m["first_version_approval_rate"] == 0
    client = TestClient(create_app(p, start_worker=False))
    assert "design quality" in client.get("/static/app.js").text
    assert client.get("/api/agents").json()[[x["id"] for x in client.get("/api/agents").json()].index("uiux-design")]["design"]["approved"] == 1
