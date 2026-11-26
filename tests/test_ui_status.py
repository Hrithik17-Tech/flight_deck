"""Truthful status for the dashboard (UI audit U3, U4, U7): active-task denominators, failures closed when work is
cancelled, and decision records that say what actually happened."""
from __future__ import annotations

import re

from fastapi.testclient import TestClient

from poa import metrics
from poa.contracts import Decision, DecisionKind, FailureCategory
from poa.server import create_app
from test_execution import make, to_contracts


def _handoff_only(p):
    for a in p.agents:
        if a.id == "llm-standin":
            a.available = False
        if a.id == "claude-standin":
            a.available = True


def test_cancel_run_closes_open_failures_and_records_cancel(tmp_path):
    p, _ = make(tmp_path)
    _handoff_only(p)
    rid = to_contracts(p)
    p.tick(rid)
    key = p.store.tasks(rid)[0]["key"]
    p._record_failure(rid, key, 1, FailureCategory.TRANSIENT, "agent unreachable", "timeout", "pending recovery", "RECOVERING")
    assert metrics.run_summary(p, rid)["open_failures"] == 1
    p.cancel_run(rid, "alice", "superseded by another run")
    assert {f.status for f in p.failures(rid)} == {"CLOSED"}
    assert metrics.run_summary(p, rid)["open_failures"] == 0
    assert metrics.overview(p)["kpis"]["failures_open"] == 0
    kinds = [d.kind for d in p.store.get_all(rid, "decision", Decision)]
    assert DecisionKind.CANCELLED in kinds and DecisionKind.REJECTED not in kinds


def test_active_task_denominator_excludes_history(tmp_path):
    p, _ = make(tmp_path)
    _handoff_only(p)
    rid = to_contracts(p)
    rows = p.store.tasks(rid)
    p.cancel_task(rid, rows[-1]["key"], "alice", "not needed")
    s = metrics.run_summary(p, rid)
    assert s["tasks"] == len(rows) and s["active_tasks"] == len(rows) - 1
    k = metrics.overview(p)["kpis"]
    assert k["tasks_active"] == len(rows) - 1
    assert DecisionKind.CANCELLED in [d.kind for d in p.store.get_all(rid, "decision", Decision)]


def test_dashboard_shell_and_static_assets(tmp_path):
    p, _ = make(tmp_path)
    client = TestClient(create_app(p, start_worker=False))
    html = client.get("/").text
    for needle in ('class="skip-link"', 'id="dialog"', 'id="loadbar"', "/static/app.js", "/static/app.css"):
        assert needle in html
    css = client.get("/static/app.css").text
    assert "minmax(0, 1fr)" in css and ":focus-visible" in css           # U1 phone overflow, U10 focus ring
    js = client.get("/static/app.js").text
    assert not re.search(r"(?<![\w.])prompt\(|window\.prompt\(", js)       # U9: decisions use the dialog, not prompt()
    assert "tipAttr(" in js                                                 # U8: tooltips escaped twice
