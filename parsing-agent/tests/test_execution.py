"""Execution, verification, recovery, knowledge, adapters and API (with a scripted model)."""
import json
import re

import pytest

from poa.contracts import (AgentResult, CheckResult, CriterionOutcome, FailureRecord, Level, TaskContract,
                           Verification, VerificationStatus, VerifierAssessment)
from poa.contracts.agent import CriterionAssessment
from poa.engine.workspace import Diff
from poa.llm.service import FakeBackend, LLMService, ModelConfig
from poa.pipeline import Pipeline
from poa.planning.registry import load_registry
from poa.policy.engine import load_policy
from poa.store.db import KnowledgeStore, Store
from poa.verify import VerifyInput, combine

from conftest import DEMO, INPUTS, ROOT, analysis_response, gap_response, plan_response


def _contract(req_user: str) -> dict:
    return json.loads(re.search(r"<contract>\n(.*?)\n</contract>", req_user, re.S).group(1))


def executor(fail_first: set[str] = frozenset(), always_fail: set[str] = frozenset()):
    """Scripted stand-in: writes a test (failing on the first attempt of selected tasks) and a doc."""
    def respond(req):
        c = _contract(req.user)
        key = c["task_id"].split(":")[-1].replace("-", "_").lower()
        failing = key.upper().replace("_", "-") in always_fail or (key.upper().replace("_", "-") in fail_first
                                                                   and not c["previous_attempts"])
        body = "def test_ok():\n    assert 1 + 1 == 3\n" if failing else "def test_ok():\n    assert 1 + 1 == 2\n"
        return {"status": "SUCCESS", "summary": f"did {c['title']}",
                "files": [{"path": f"tests/test_{key}.py", "change_type": "added", "content": body, "summary": "test"},
                          {"path": f"docs/{key}.md", "change_type": "added", "content": f"# {c['title']}\n", "summary": "doc"}],
                "criteria": [{"criterion_id": a["id"], "outcome": "MET", "evidence": "test added"}
                             for a in c["acceptance_criteria"]],
                "assumptions": [], "issues": [], "blockers": [], "failure_category": ""}
    return respond


def verifier(req):
    ids = re.findall(r'"(TAC-\d+) \(', req.user)
    return {"criteria": [{"criterion_id": i, "outcome": "MET", "evidence": "diff adds a test", "notes": ""} for i in ids],
            "requirement_fulfilment": "serves the requirement", "business_rule_violations": [], "unhandled_edge_cases": [],
            "regression_risks": [], "security_concerns": [], "scope_violations": [], "plan_deviation": "", "recommendation": ""}


def make(tmp_path, self_test: bool = False, **exec_kw) -> tuple[Pipeline, FakeBackend]:
    def analyst(r):
        if r.purpose.startswith("gap"):
            return gap_response(r)
        return analysis_response(clarified='kind="CLARIFICATION"' in r.user)
    fake = FakeBackend({"analyst": analyst, "planner": plan_response, "executor": executor(**exec_kw), "verifier": verifier})
    store = Store(f"sqlite:///{(tmp_path / 'poa.db').as_posix()}")
    p = Pipeline(store=store, llm=LLMService(fake, ModelConfig(), store), policy=load_policy(ROOT / "config" / "policy.toml"),
                 agents=load_registry(ROOT / "agents"), home=tmp_path)
    if not self_test:                    # recovery tests need the first attempt to reach verification and fail there
        for a in p.agents:
            if a.id == "llm-standin":
                a.adapter.config["self_test_rounds"] = "0"
    return p, fake


def to_contracts(p: Pipeline) -> str:
    rid = p.start("Leave", [INPUTS / "leave-enhancements-brd.md", INPUTS / "hr-sync-meeting.vtt"], [], DEMO)
    p.advance(rid)
    p.clarify(rid, "Threshold is 5 working days.", "priya")
    p.advance(rid)
    p.approve_plan(rid, "alice", "ok")
    return rid


def test_full_execution_with_recovery(tmp_path):
    before = sorted(x.name for x in (DEMO / "tests").iterdir())
    p, fake = make(tmp_path, fail_first={"T-03"})
    rid = to_contracts(p)
    assert p.run_until_idle(rid) == "COMPLETED"
    tasks = {t["key"]: t for t in p.store.tasks(rid)}
    assert all(t["state"] == "VERIFIED" for t in tasks.values())
    assert tasks["T-03"]["attempts"] == 2 and tasks["T-01"]["attempts"] == 1
    # attempt 1 of T-03: agent claimed SUCCESS, POA's own test run failed it -> retried with feedback
    v1 = p.store.get(rid, "verification:T-03", Verification, version=1)
    assert v1.status == VerificationStatus.FAILED_VERIFICATION
    assert any(c.name == "project_tests" and not c.passed for c in v1.checks)
    c2 = p.store.get(rid, "contract:T-03", TaskContract)
    assert c2.version == 2 and "project_tests" in c2.previous_attempts[0]
    f = p.failures(rid)
    assert len(f) == 1 and f[0].category.value == "VERIFICATION" and f[0].status == "RESOLVED"
    # T-02 depends on T-01: it was dispatched only after T-01 was VERIFIED, from a base that contains T-01's work
    c_t02 = p.store.get(rid, "contract:T-02", TaskContract)
    assert (p.workspaces.base(rid) / "docs" / "t_01.md").exists()
    from pathlib import Path
    assert (Path(c_t02.workspace) / "docs" / "t_01.md").exists()
    # knowledge: verified features and the lesson from the failed attempt; the user's clarification is a decision
    k = p.knowledge.list("demo-hr-portal")
    assert any(x["kind"] == "feature" and x["provenance"] == "TEST_VERIFIED" for x in k)
    assert any(x["kind"] == "lesson" and x["provenance"] == "EXECUTION_VERIFIED" for x in k)
    assert any(x["kind"] == "decision" and x["provenance"] == "USER_CONFIRMED" for x in k)
    assert any(x["kind"] == "feature" and x["provenance"] == "CODE_VERIFIED" for x in k)    # feature catalogue
    # the user's project was never touched
    assert sorted(x.name for x in (DEMO / "tests").iterdir()) == before
    from poa import metrics
    o = metrics.overview(p)
    assert o["kpis"]["false_success_caught"] == 1 and o["kpis"]["tasks_verified"] == 5
    assert o["kpis"]["first_pass_rate"] == 0.8


def test_retry_budget_exhausted_escalates_then_human_retry(tmp_path):
    p, _ = make(tmp_path, always_fail={"T-04"})
    rid = to_contracts(p)
    assert p.run_until_idle(rid) == "NEEDS_ATTENTION"
    t4 = p.store.task(f"{rid}:T-04")
    assert t4["state"] == "BLOCKED" and t4["attempts"] == 3
    assert [f.status for f in p.failures(rid)].count("ESCALATED") == 1
    with pytest.raises(Exception):
        p.retry_task(rid, "T-01", "alice", "not blocked")
    p.cancel_task(rid, "T-04", "alice", "out of budget")
    p.run_until_idle(rid)
    assert p.store.run(rid)["status"] == "COMPLETED_WITH_ISSUES"


def test_reassign_withdraws_handoff_and_routes_to_new_agent(tmp_path):
    p, _ = make(tmp_path)
    for a in p.agents:
        if a.id == "llm-standin":
            a.available = False
        if a.id == "claude-standin":
            a.available = True   # interactive handoff session
    rid = to_contracts(p)
    p.tick(rid)
    assert p.store.task(f"{rid}:T-01")["agent_id"] == "claude-standin"
    for a in p.agents:
        if a.id == "llm-standin":
            a.available = True
    with pytest.raises(Exception):
        p.reassign_task(rid, "T-01", "nobody", "alice", "x")
    for t in p.store.tasks(rid):
        if t["state"] in ("APPROVED", "READY", "DISPATCHED"):
            p.reassign_task(rid, t["key"], "llm-standin", "alice", "automate the demo")
    assert (tmp_path / "handoff" / rid / "tasks" / "T-01.contract.withdrawn-v1.json").exists()
    assert p.run_until_idle(rid) == "COMPLETED"
    assert p.store.get(rid, "contract:T-01", TaskContract).assigned_agent == "llm-standin"


def test_cancel_run(tmp_path):
    p, _ = make(tmp_path)
    for a in p.agents:
        if a.id == "llm-standin":
            a.available = False
        if a.id == "claude-standin":
            a.available = True
    rid = to_contracts(p)
    p.tick(rid)                                               # some tasks dispatched to the handoff stand-in
    with pytest.raises(Exception):
        p.cancel_run(rid, "alice", " ")
    p.cancel_run(rid, "alice", "superseded by another run")
    assert p.store.run(rid)["status"] == "CANCELLED"
    assert {t["state"] for t in p.store.tasks(rid)} <= {"CANCELLED", "SUPERSEDED"}
    assert (tmp_path / "handoff" / rid / "tasks" / "T-01.contract.withdrawn-v1.json").exists()
    assert p.tick(rid)["skipped"]


def test_handoff_agent_and_phantom_claims(tmp_path):
    p, _ = make(tmp_path)
    for a in p.agents:
        if a.id == "llm-standin":
            a.available = False                                   # route to the Claude handoff stand-in
        if a.id == "claude-standin":
            a.available = True                                    # interactive handoff session
    rid = to_contracts(p)
    p.tick(rid)
    t1 = p.store.task(f"{rid}:T-01")
    assert t1["state"] == "DISPATCHED" and t1["agent_id"] == "claude-standin"
    c = p.store.get(rid, "contract:T-01", TaskContract)
    folder = tmp_path / "handoff" / rid / "tasks"
    assert (folder / "T-01.contract.json").exists() and c.workspace
    # the agent claims a file it never wrote: L1 must fail regardless of the verifier
    res = AgentResult(task_id=c.task_id, contract_version=c.version, agent_id="claude-standin", agent_version="0.1.0",
                      execution_id="E1", status="SUCCESS", summary="done", detailed_result="",
                      code_changes=[{"path": "app/ghost.py", "change_type": "added", "summary": "x"}])
    (folder / "T-01.result.json").write_text(res.model_dump_json())
    p.tick(rid)
    v = p.store.get(rid, "verification:T-01", Verification)
    assert v.status == VerificationStatus.FAILED_VERIFICATION
    assert any(ch.name == "claimed_changes_exist" and not ch.passed for ch in v.checks)


def test_l4_rules():
    from poa.contracts import PlannedCriterion
    base = dict(contract_id="R:T-1@v1", task_id="R:T-1", version=1, run_id="R", project_id="p", plan_version=1,
                requirement_set_version=1, parent_requirement_keys=["R-1"], title="t", type="TESTING", objective="o",
                description="d", context="", source_references=[], project_references=[], existing_functionality=[],
                required_modifications=[], expected_outcome="", scope_in=[], scope_out=[], files_hint=[], dependencies=[],
                upstream_results=[], assumptions=[], constraints=[], business_rules=[], edge_cases=[],
                acceptance_criteria=[PlannedCriterion(id="TAC-1", statement="s", verification_method="AUTOMATED_TEST", covers=[])],
                requirement_criteria=[], verification_requirements=[], risk="LOW", priority="MUST", assigned_agent="a",
                required_capabilities=[], permissions=[], execution_mode="x", approval_status="NOT_REQUIRED",
                expected_artifacts=[], expected_evidence=[], retry_policy={}, time_limit_seconds=60, cost_limit_usd=1)
    contract = TaskContract(**base)
    result = AgentResult(task_id="R:T-1", contract_version=1, agent_id="a", agent_version="1", execution_id="E",
                         status="SUCCESS", summary="", detailed_result="")
    vi = VerifyInput(contract=contract, result=result, workspace=ROOT, diff=Diff(files=[], patch=""), test_command="")
    met = VerifierAssessment(criteria=[CriterionAssessment(criterion_id="TAC-1", outcome="MET", evidence="e", notes="")],
                             requirement_fulfilment="", business_rule_violations=[], unhandled_edge_cases=[],
                             regression_risks=[], security_concerns=[], scope_violations=[], plan_deviation="", recommendation="")
    ok = [CheckResult(level=1, name="x", passed=True, detail="")]
    assert combine(vi, ok, {}, met, "").status == VerificationStatus.VERIFIED
    # verifier says MET but deterministic evidence is missing -> PARTIAL, never VERIFIED
    v = combine(vi, ok, {"TAC-1": "no tests"}, met, "")
    assert v.status == VerificationStatus.PARTIALLY_VERIFIED and v.criteria[0].outcome == CriterionOutcome.PARTIAL
    # an L1 failure can never be overridden by the model
    assert combine(vi, [CheckResult(level=1, name="t", passed=False, detail="")], {}, met, "").status \
        == VerificationStatus.FAILED_VERIFICATION
    assert combine(vi, ok, {}, None, "down").status == VerificationStatus.NOT_VERIFIABLE
    warn = met.model_copy(update={"regression_risks": ["r"]})
    assert combine(vi, ok, {}, warn, "").status == VerificationStatus.VERIFIED_WITH_WARNINGS
    from poa.contracts.agent import SecurityConcern
    high = VerifyInput(contract=contract.model_copy(update={"risk": Level.HIGH}), result=result, workspace=ROOT,
                       diff=vi.diff, test_command="")
    real = SecurityConcern(concern="token not checked", is_actual_problem=True, severity="HIGH")
    sec = met.model_copy(update={"security_concerns": [real]})
    assert combine(high, ok, {}, sec, "").status == VerificationStatus.FAILED_VERIFICATION
    # an observation that something is fine can never fail a task (seen live: verifier listed praise as a concern)
    praise = SecurityConcern(concern="no user token is needed for an in-process job", is_actual_problem=False, severity="LOW")
    assert combine(high, ok, {}, met.model_copy(update={"security_concerns": [praise]}), "").status == VerificationStatus.VERIFIED
    minor = SecurityConcern(concern="verbose error message", is_actual_problem=True, severity="LOW")
    assert combine(high, ok, {}, met.model_copy(update={"security_concerns": [minor]}), "").status \
        == VerificationStatus.VERIFIED_WITH_WARNINGS


def test_knowledge_provenance_rules(tmp_path):
    k = KnowledgeStore(Store(f"sqlite:///{(tmp_path / 'k.db').as_posix()}"))
    assert k.write("p", "feature", "leave approval", "single manager approval", "CODE_VERIFIED", "s1") == "ACTIVE"
    assert k.write("p", "feature", "leave approval", "single manager approval", "CODE_VERIFIED", "s1") == "UNCHANGED"
    assert k.write("p", "feature", "leave approval", "maybe two levels", "INFERRED", "s2") == "HYPOTHESIS"
    assert k.write("p", "feature", "leave approval", "two-level approval", "TEST_VERIFIED", "s3") == "ACTIVE"
    assert k.write("p", "decision", "threshold", "5 working days", "USER_CONFIRMED", "s4") == "ACTIVE"
    assert k.write("p", "decision", "threshold", "3 days", "CODE_VERIFIED", "s5") == "CONFLICT"
    rel = k.relevant("p", "what is the leave approval threshold in working days")
    assert {r["statement"] for r in rel} == {"two-level approval", "5 working days"}     # never the hypothesis


def test_http_adapter(monkeypatch, tmp_path):
    import httpx
    from poa.adapters import HttpAdapter
    from poa.contracts import AdapterSpec, AgentManifest
    sent = {}

    def fake_post(url, json=None, headers=None, timeout=None):
        sent.update(url=url, body=json, headers=headers)
        return httpx.Response(202)
    monkeypatch.setattr(httpx, "post", fake_post)
    monkeypatch.setenv("MOCHI_TOKEN", "secret")
    agent = AgentManifest(id="mochi", name="m", description="", version="1", responsibilities=[], capabilities=["x"],
                          supported_task_types=["TESTING"], technologies=[],
                          adapter=AdapterSpec(type="http", config={"url": "http://m/tasks", "auth_ref": "env:MOCHI_TOKEN"}))
    p, _ = make(tmp_path)
    rid = to_contracts(p)
    c = p.store.get(rid, "contract:T-01", TaskContract)
    out = HttpAdapter().dispatch(c, agent, tmp_path)
    assert out.accepted and sent["headers"]["Authorization"] == "Bearer secret"
    assert sent["body"]["result_callback"].endswith(f"/api/runs/{rid}/tasks/T-01/result")
    monkeypatch.setattr(httpx, "post", lambda *a, **k: (_ for _ in ()).throw(httpx.ConnectError("down")))
    out = HttpAdapter().dispatch(c, agent, tmp_path)
    assert not out.accepted and out.transient


def test_dashboard_login_and_attribution(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from poa.server import create_app
    monkeypatch.setenv("POA_DASHBOARD_USERS", "alice:s3cret-a,bob:s3cret-b")
    p, _ = make(tmp_path)
    client = TestClient(create_app(p, start_worker=False))
    assert client.get("/api/overview").status_code == 401
    assert client.get("/").status_code == 200                                    # the page loads and shows login
    assert client.post("/api/login", json={"token": "wrong"}).status_code == 401
    assert client.post("/api/login", json={"token": "s3cret-b"}).json()["user"] == "bob"
    assert {k: v for k, v in client.get("/api/me").json().items() if k in ("auth", "user")} == {"auth": True, "user": "bob"}
    assert client.get("/api/overview").status_code == 200
    rid = client.post("/api/intake", json={"source": "mochi", "title": "t", "text": "HR needs a CSV report."}).json()["run_id"]
    client.post(f"/api/runs/{rid}/clarify", json={"answers": "fine"}, headers={"X-POA-Actor": "mallory"})
    from poa.contracts import Decision
    assert p.store.get_all(rid, "decision", Decision)[-1].actor == "bob"          # header cannot impersonate
    other = TestClient(create_app(p, start_worker=False))
    assert other.get("/api/overview", headers={"Authorization": "Bearer s3cret-a"}).status_code == 200
    forged = TestClient(create_app(p, start_worker=False), cookies={"poa_session": "alice.deadbeef"})
    assert forged.get("/api/overview").status_code == 401


def test_runs_do_not_block_each_other(tmp_path):
    import threading
    import time
    from fastapi.testclient import TestClient
    from poa.server import create_app
    p, _ = make(tmp_path)
    app = create_app(p, start_worker=False)
    client = TestClient(app)
    a = client.post("/api/intake", json={"source": "chat", "title": "A", "text": "HR needs a CSV report."}).json()["run_id"]
    b = client.post("/api/intake", json={"source": "chat", "title": "B", "text": "Add a reminder e-mail."}).json()["run_id"]
    for rid in (a, b):
        app.state.worker.step(rid)
    held = threading.Event()

    def hold_a():
        with app.state.worker.lock_for(a):
            held.set()
            time.sleep(1.5)                                   # run A busy (e.g. a long model call)
    threading.Thread(target=hold_a).start()
    held.wait()
    t0 = time.monotonic()
    r = client.post(f"/api/runs/{b}/accept-requirements", json={"reason": "go"})
    assert r.status_code in (200, 409) and time.monotonic() - t0 < 1.0   # B is not blocked by A
    assert client.get("/api/overview").status_code == 200


def test_worker_runs_agents_outside_the_run_lock_and_recovers_restarts(tmp_path):
    import threading
    from poa.server import Worker
    p, fake = make(tmp_path)
    rid = to_contracts(p)
    w = Worker(p)
    seen_locked, owned = [], []
    original = fake.responders["executor"]

    def executor_probe(req):
        lk = w.lock_for(rid)
        if not seen_locked:                         # first job: the dispatching step has released the lock
            got = lk.acquire(blocking=False)
            if got:
                lk.release()
            seen_locked.append(got)
        owned.append(lk._is_owned())                # no job runs while holding the run lock itself
        return original(req)
    fake.responders["executor"] = executor_probe
    t = threading.Thread(target=w.step, args=(rid,))
    t.start()
    t.join(30)
    w.drain()
    assert seen_locked and all(seen_locked) and not any(owned)   # executors ran outside the run lock
    for _ in range(30):
        w.step(rid)
        w.drain()
        if p.store.run(rid)["status"] == "COMPLETED":
            break
    assert p.store.run(rid)["status"] == "COMPLETED"
    # restart recovery: a task left DISPATCHED to the in-process agent without a result is retried at once
    (tmp_path / "second").mkdir()
    p2, _ = make(tmp_path / "second")
    rid2 = to_contracts(p2)
    jobs = []
    p2.tick(rid2, defer=jobs)                        # dispatched, but the process "dies" before running the jobs
    assert jobs and p2.store.task(f"{rid2}:{jobs[0][0]}")["state"] == "DISPATCHED"
    assert len(p2.recover_interrupted()) == len(jobs)
    assert p2.store.task(f"{rid2}:{jobs[0][0]}")["state"] == "FAILED"
    assert p2.run_until_idle(rid2) == "COMPLETED"


def test_standin_self_tests_and_fixes_its_own_failures(tmp_path):
    p, fake = make(tmp_path, self_test=True)
    rounds = []
    base = executor()

    def flaky(req):
        out = base(req)
        if "<self_test_failure>" not in req.user:               # first try: a failing test
            out["files"][0]["content"] = "def test_ok():\n    assert 1 + 1 == 3\n"
        else:
            rounds.append("fix")
            assert "assert 1 + 1 == 3" in req.user or "AssertionError" in req.user or "failed" in req.user
        return out
    fake.responders["executor"] = flaky
    rid = to_contracts(p)
    assert p.run_until_idle(rid) == "COMPLETED"
    assert rounds                                              # it was given its own failures and fixed them
    r = p.store.get(rid, "result:T-01", AgentResult)
    assert [t.outcome for t in r.tests_performed] == ["failed", "passed"]
    assert p.store.get(rid, "contract:T-01", TaskContract).verification_command
    assert not p.failures(rid)                                  # fixed before handing over: no failed verification


def test_notifications_on_human_decisions(tmp_path, monkeypatch):
    import httpx
    import time
    from poa.notify import Notifier
    sent = []
    monkeypatch.setattr(httpx, "post", lambda url, json=None, timeout=None, headers=None: sent.append((url, json, headers or {})) or httpx.Response(200))
    p, _ = make(tmp_path)
    p.store.on_status = Notifier(p.store, "https://hooks.example/x", "text", "https://poa.example")
    rid = p.start("Leave", [INPUTS / "leave-enhancements-brd.md", INPUTS / "hr-sync-meeting.vtt"], [], DEMO)
    p.advance(rid)
    for _ in range(50):
        if sent:
            break
        time.sleep(0.05)
    assert sent and "needs answers to clarification questions" in sent[0][1]["text"]
    assert f"https://poa.example/#/runs/{rid}" in sent[0][1]["text"]
    assert sent[0][2]["X-POA-Request-Id"] == rid and sent[0][2]["Idempotency-Key"]     # C1 on every webhook
    p.store.on_status = Notifier(p.store, "https://hooks.example/x", "json")
    monkeypatch.setattr(httpx, "post", lambda *a, **k: (_ for _ in ()).throw(httpx.ConnectError("down")))
    p.clarify(rid, "Threshold is 5 working days.", "priya")
    p.advance(rid)                                            # webhook down: the run still progresses
    assert p.store.run(rid)["status"] == "AWAITING_PLAN_APPROVAL"
    for _ in range(50):
        if any("notification failed" in e["reason"] for e in p.store.events(rid)):
            break
        time.sleep(0.05)
    assert any("notification failed" in e["reason"] for e in p.store.events(rid))


def test_api_intake_overview_and_callbacks(tmp_path):
    from fastapi.testclient import TestClient
    from poa.server import create_app
    p, _ = make(tmp_path)
    app = create_app(p, start_worker=False)
    client = TestClient(app)
    assert client.get("/").status_code == 200 and "POA Control Room" in client.get("/").text
    r = client.post("/api/intake", json={"source": "mochi", "title": "From Mochi", "requester": "priya",
                                         "text": (INPUTS / "leave-enhancements-brd.md").read_text(encoding="utf-8"),
                                         "project_path": str(DEMO)})
    rid = r.json()["run_id"]
    app.state.worker.step(rid)
    d = client.get(f"/api/runs/{rid}").json()
    assert d["settings"]["channel"] == "mochi" and d["requirements"] and d["run"]["status"] == "AWAITING_CLARIFICATION"
    assert client.post(f"/api/runs/{rid}/approve", json={}).status_code == 409           # illegal in this state
    client.post(f"/api/runs/{rid}/clarify", json={"answers": "Threshold is 5 working days."}, headers={"X-POA-Actor": "priya"})
    app.state.worker.step(rid)
    assert client.get(f"/api/runs/{rid}").json()["run"]["status"] == "AWAITING_PLAN_APPROVAL"
    client.post(f"/api/runs/{rid}/approve", json={"reason": "ok"})
    for _ in range(60):
        app.state.worker.step(rid)
        app.state.worker.drain()
        if p.store.run(rid)["status"] == "COMPLETED":
            break
    o = client.get("/api/overview").json()
    assert o["kpis"]["runs"] == 1 and o["kpis"]["tasks_verified"] == 5 and o["kpis"]["cost_usd"] == 0
    assert client.post(f"/api/runs/{rid}/tasks/T-01/result", json={"bad": 1}).status_code == 422
    assert client.get("/api/agents").json()[0]["id"] == "llm-standin"
    assert client.get("/api/knowledge").json()
    assert "Requirement coverage matrix" in client.get(f"/api/runs/{rid}/report").text


def _git_repo(tmp_path):
    import subprocess
    from poa.engine.workspace import GIT
    ws = tmp_path / "ws"
    (ws / "app").mkdir(parents=True)
    (ws / "app" / "__init__.py").write_text("")
    (ws / "app" / "calc.py").write_text("def half_days(n):\n    return n\n")
    subprocess.run([*GIT, "init", "-q"], cwd=ws, check=True)
    subprocess.run([*GIT, "add", "-A"], cwd=ws, check=True)
    subprocess.run([*GIT, "commit", "-qm", "base"], cwd=ws, check=True)
    base = subprocess.run([*GIT, "rev-parse", "HEAD"], cwd=ws, capture_output=True, text=True).stdout.strip()
    return ws, base


def test_fail_before_check_rejects_tests_that_do_not_prove_the_change(tmp_path):
    from poa.engine.workspace import Workspaces
    from poa.verify import deterministic_checks, evidence_checks, fail_before_check
    from poa.contracts import PlannedCriterion
    ws, base = _git_repo(tmp_path)
    (ws / "app" / "calc.py").write_text("def half_days(n):\n    return n * 0.5\n")          # the real change
    contract = TaskContract.model_validate({**_contract_base(), "type": "BACKEND_DEVELOPMENT", "base_ref": base,
                                            "acceptance_criteria": [PlannedCriterion(id="TAC-1", statement="s",
                                                                    verification_method="AUTOMATED_TEST", covers=[])]})
    claims = [{"path": "app/calc.py", "change_type": "modified", "summary": ""},
              {"path": "tests/test_calc.py", "change_type": "added", "summary": ""}]
    result = AgentResult(task_id="R:T-1", contract_version=1, agent_id="a", agent_version="1", execution_id="E",
                         status="SUCCESS", summary="", detailed_result="", code_changes=claims)
    (ws / "tests").mkdir()
    cmd = "{python} -m pytest -q -p no:cacheprovider"
    # tautological test: passes with or without the change
    (ws / "tests" / "test_calc.py").write_text("def test_t():\n    requested = 0.5\n    assert requested <= 1\n")
    vi = VerifyInput(contract=contract, result=result, workspace=ws, diff=Workspaces(tmp_path).diff(ws, base), test_command=cmd)
    checks, facts, _ = deterministic_checks(vi)
    fb = fail_before_check(vi, facts)
    assert fb is not None and not fb.passed
    _, missing = evidence_checks(vi, facts)
    assert "do not demonstrate" in missing["TAC-1"]
    # a real test calls the production code and fails on the original revision
    (ws / "tests" / "test_calc.py").write_text("from app.calc import half_days\n\ndef test_t():\n    assert half_days(1) == 0.5\n")
    vi = VerifyInput(contract=contract, result=result, workspace=ws, diff=Workspaces(tmp_path).diff(ws, base), test_command=cmd)
    checks, facts, _ = deterministic_checks(vi)
    assert fail_before_check(vi, facts).passed
    assert evidence_checks(vi, facts)[1] == {}


def _contract_base():
    return dict(contract_id="R:T-1@v1", task_id="R:T-1", version=1, run_id="R", project_id="p", plan_version=1,
                requirement_set_version=1, parent_requirement_keys=["R-1"], title="t", type="TESTING", objective="o",
                description="d", context="", source_references=[], project_references=[], existing_functionality=[],
                required_modifications=[], expected_outcome="", scope_in=[], scope_out=[], files_hint=[], dependencies=[],
                upstream_results=[], assumptions=[], constraints=[], business_rules=[], edge_cases=[],
                acceptance_criteria=[], requirement_criteria=[], verification_requirements=[], risk="LOW", priority="MUST",
                assigned_agent="a", required_capabilities=[], permissions=[], execution_mode="x",
                approval_status="NOT_REQUIRED", expected_artifacts=[], expected_evidence=[], retry_policy={},
                time_limit_seconds=60, cost_limit_usd=1)


def test_criterion_ids_are_matched_tolerantly():
    from poa.contracts import PlannedCriterion
    c = TaskContract.model_validate({**_contract_base(), "acceptance_criteria": [
        PlannedCriterion(id="T-01-AC-1", statement="s", verification_method="INSPECTION", covers=[])]})
    r = AgentResult(task_id="R:T-1", contract_version=1, agent_id="a", agent_version="1", execution_id="E",
                    status="SUCCESS", summary="", detailed_result="")
    a = VerifierAssessment(criteria=[CriterionAssessment(criterion_id="AC-1", outcome="MET", evidence="e", notes="")],
                           requirement_fulfilment="", business_rule_violations=[], unhandled_edge_cases=[],
                           regression_risks=[], security_concerns=[], scope_violations=[], plan_deviation="", recommendation="")
    v = combine(VerifyInput(contract=c, result=r, workspace=ROOT, diff=Diff(files=[], patch=""), test_command=""),
                [CheckResult(level=1, name="x", passed=True, detail="")], {}, a, "")
    assert v.criteria[0].outcome == CriterionOutcome.MET and v.status == VerificationStatus.VERIFIED


def test_policy_overrides_project_requirement_task(tmp_path):
    from poa.contracts import Plan
    from poa.pipeline import WorkflowError
    p, _ = make(tmp_path)
    p.policy.project_modes = {"demo-hr-portal": "approve_high_up"}
    rid = p.start("Leave", [INPUTS / "leave-enhancements-brd.md", INPUTS / "hr-sync-meeting.vtt"], [], DEMO)
    assert p.store.run(rid)["approval_mode"] == "approve_medium_up"       # global is stricter than the project
    p.advance(rid)
    p.clarify(rid, "Threshold is 5 working days.", "priya")
    p.advance(rid)
    before = p.store.get(rid, "plan", Plan)
    assert not any(r.startswith("T-01 ") for r in before.approval_reasons)   # LOW risk design task
    with pytest.raises(WorkflowError):
        p.set_override(rid, "tasks", "T-01", "autonomous", "alice")       # cannot loosen
    p.set_override(rid, "tasks", "T-01", "approve_all", "alice")
    after = p.store.get(rid, "plan", Plan)
    assert after.version == before.version + 1 and any(r.startswith("T-01 ") for r in after.approval_reasons)
    p.set_override(rid, "requirements", "R-004", "approve_all", "alice")
    assert any(r.startswith("T-04 ") for r in p.store.get(rid, "plan", Plan).approval_reasons)
    p.approve_plan(rid, "alice", "ok")
    assert p.store.get(rid, "contract:T-01", TaskContract).approval_status == "APPROVED"
    with pytest.raises(WorkflowError):
        p.set_override(rid, "tasks", "T-02", "approve_all", "alice")      # too late: plan approved


def test_mcp_adapter_inline_result_and_errors(tmp_path):
    import httpx
    from poa.adapters import McpAdapter
    from poa.contracts import AdapterSpec, AgentManifest
    p, _ = make(tmp_path)
    rid = to_contracts(p)
    c = p.store.get(rid, "contract:T-01", TaskContract)
    calls = []

    def server(stream: bool, tool_result: dict):
        def handle(request: httpx.Request) -> httpx.Response:
            msg = json.loads(request.content)
            calls.append((msg["method"], request.headers.get("mcp-session-id")))
            if "id" not in msg:
                return httpx.Response(202)
            result = {"initialize": {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}, "serverInfo": {"name": "agent"}},
                      "tools/list": {"tools": [{"name": "execute_task", "inputSchema": {"type": "object"}}]},
                      "tools/call": tool_result}[msg["method"]]
            body = {"jsonrpc": "2.0", "id": msg["id"], "result": result}
            if stream:
                return httpx.Response(200, headers={"content-type": "text/event-stream", "mcp-session-id": "S1"},
                                      text=f"event: message\ndata: {json.dumps(body)}\n\n")
            return httpx.Response(200, json=body, headers={"mcp-session-id": "S1"})
        return httpx.MockTransport(handle)

    agent = AgentManifest(id="mcp-agent", name="m", description="", version="1", responsibilities=[], capabilities=["*"],
                          supported_task_types=["ARCHITECTURE_DESIGN"], technologies=[],
                          adapter=AdapterSpec(type="mcp", config={"url": "http://agent/mcp"}))
    result = AgentResult(task_id=c.task_id, contract_version=c.version, agent_id="mcp-agent", agent_version="1",
                         execution_id="E1", status="SUCCESS", summary="done", detailed_result="").model_dump(mode="json")
    out = McpAdapter(server(True, {"content": [], "structuredContent": result})).dispatch(c, agent, tmp_path)
    assert out.accepted and "returned a result" in out.detail
    assert json.loads((tmp_path / "handoff" / rid / "tasks" / "T-01.result.json").read_text())["execution_id"] == "E1"
    assert [m for m, _ in calls] == ["initialize", "notifications/initialized", "tools/list", "tools/call"]
    assert calls[-1][1] == "S1"                                       # session id is carried after initialize
    async_ok = McpAdapter(server(False, {"content": [{"type": "text", "text": "queued"}]})).dispatch(c, agent, tmp_path)
    assert async_ok.accepted and "awaiting callback" in async_ok.detail
    err = McpAdapter(server(False, {"isError": True, "content": [{"type": "text", "text": "no capacity"}]})).dispatch(c, agent, tmp_path)
    assert not err.accepted and "no capacity" in err.detail
    wrong = agent.model_copy(update={"adapter": AdapterSpec(type="mcp", config={"url": "http://agent/mcp", "tool": "other"})})
    assert "does not expose" in McpAdapter(server(False, {})).dispatch(c, wrong, tmp_path).detail
    down = McpAdapter(httpx.MockTransport(lambda r: httpx.Response(503))).dispatch(c, agent, tmp_path)
    assert not down.accepted and down.transient


def test_requirement_change_after_execution(tmp_path):
    from conftest import req as mkreq, quote, task as mktask
    from poa.contracts import Plan, RequirementSet
    CHANGE = "The CSV must also include the department. Carry-forward is dropped. Add a weekly digest e-mail to HR."

    def analyst(r):
        if r.purpose.startswith("gap"):
            g = gap_response(r)
            if "change request by" in r.user or "R-005" in r.user:
                g["findings"] = [f for f in g["findings"] if f["requirement_key"] != "R-004"] + [
                    {"requirement_key": "R-005", "classification": "NEW", "rationale": "new", "evidence_ids": [],
                     "existing_components": [], "required_changes": [], "impacts": [], "confidence": "IMPLIED", "open_questions": []}]
            return g
        if r.purpose == "requirement change analysis":
            base = {x["key"]: x for x in analysis_response(clarified=True)["requirements"]}
            r3 = {**base["R-003"], "description": "Monthly leave report CSV including department",
                  "source_quotes": [quote("S4-001", "The CSV must also include the department")]}
            sneaky = {**base["R-001"], "description": "reworded by the model",
                      "source_quotes": [quote("S1-005", "must be approved by the reporting manager first")]}
            return {"change_summary": "department in CSV; carry-forward dropped; weekly digest",
                    "modified": [r3, sneaky],
                    "added": [mkreq("R-005", "Weekly digest e-mail to HR", [quote("S4-001", "Add a weekly digest e-mail to HR")])],
                    "removed": [{"key": "R-004", "reason": "dropped", "source_quotes": [quote("S4-001", "Carry-forward is dropped")]}],
                    "ambiguities": [], "contradictions": [], "missing_information": [], "assumptions": [], "risks": []}
        return analysis_response(clarified='kind="CLARIFICATION"' in r.user)

    def planner(r):
        if "<requirement_change>" in r.user:
            return {"solution": {"summary": "delta", "approach_rationale": "", "reuse": [], "alternatives": [], "risks": [],
                                 "assumptions": []}, "open_questions": [],
                    "tasks": [mktask("T-06", "Add department to CSV", "BACKEND_DEVELOPMENT", ["R-003"], deps=["T-01"],
                                     covers=["R-003/AC-1", "R-003/AC-2"]),
                              mktask("T-07", "Weekly digest", "BACKEND_DEVELOPMENT", ["R-005"], covers=["R-005/AC-1"])]}
        return plan_response(r)

    fake = FakeBackend({"analyst": analyst, "planner": planner, "executor": executor(), "verifier": verifier})
    store = Store(f"sqlite:///{(tmp_path / 'poa.db').as_posix()}")
    p = Pipeline(store=store, llm=LLMService(fake, ModelConfig(), store), policy=load_policy(ROOT / "config" / "policy.toml"),
                 agents=load_registry(ROOT / "agents"), home=tmp_path)
    rid = to_contracts(p)
    assert p.run_until_idle(rid) == "COMPLETED"

    p.change_requirements(rid, CHANGE, "priya")
    assert p.advance(rid) == "AWAITING_PLAN_APPROVAL"
    impact = {t["key"]: t["action"] for t in p._latest_dict(rid, "change_impact")["tasks"]}
    assert impact == {"T-01": "KEEP", "T-02": "KEEP", "T-03": "REWORK", "T-04": "REVERT_REVIEW", "T-05": "KEEP"}
    plan = p.store.get(rid, "plan", Plan)
    assert [t.key for t in plan.draft.tasks] == ["T-01", "T-02", "T-05", "T-06", "T-07"]
    assert plan.approval_reasons[0].startswith("requirement change: keep 3")
    assert any(i.code == "REMOVED_REQUIREMENT_IMPLEMENTED" and i.subject == "T-04" for i in plan.issues)
    assert not [i for i in plan.issues if i.severity.value == "ERROR"]
    r3 = p.store.get(rid, "requirements", RequirementSet)
    assert r3.version == 3                                                    # v1, v2 (clarified), v3 (change)
    assert any(i.code == "CHANGE_NOT_IN_CHANGE_REQUEST" and i.subject == "R-001" for i in r3.issues)
    assert next(x for x in r3.analysis.requirements if x.key == "R-001").description != "reworded by the model"

    p.approve_plan(rid, "alice", "approve change")
    states = {t["key"]: t["state"] for t in p.store.tasks(rid)}
    assert states["T-03"] == "SUPERSEDED" and states["T-04"] == "SUPERSEDED" and states["T-01"] == "VERIFIED"
    assert p.run_until_idle(rid) == "COMPLETED"
    states = {t["key"]: t["state"] for t in p.store.tasks(rid)}
    assert states["T-06"] == "VERIFIED" and states["T-07"] == "VERIFIED"
    s = p.settings(rid)
    assert s["change"] is None and s["change_history"][0]["impact"]["T-04"] == "REVERT_REVIEW"
    # contracts reference the requirement version they were based on
    assert p.store.get(rid, "contract:T-01", TaskContract).requirement_set_version == 2
    assert p.store.get(rid, "contract:T-06", TaskContract).requirement_set_version == 3


def test_renumbering_of_reused_task_keys():
    from poa.contracts import PlanDraft
    from conftest import task as mktask
    draft = PlanDraft.model_validate({"solution": {"summary": "", "approach_rationale": "", "reuse": [], "alternatives": [],
                                                   "risks": [], "assumptions": []}, "open_questions": [],
                                      "tasks": [mktask("T-02", "a", "TESTING", ["R-1"]),
                                                mktask("T-03", "b", "TESTING", ["R-1"], deps=["T-02", "T-01"]),
                                                mktask("T-09", "c", "TESTING", ["R-1"], deps=["T-03"])]})
    out, renamed = Pipeline._renumber_new_tasks(draft, {"T-01", "T-02", "T-03", "T-04"})
    assert renamed == {"T-02": "T-10", "T-03": "T-11"}
    keys = {t.key: t.depends_on for t in out.tasks}
    assert keys == {"T-10": [], "T-11": ["T-10", "T-01"], "T-09": ["T-11"]}       # T-01 is a kept task: untouched


def test_reliability_is_credited_to_the_agent_that_did_the_work(tmp_path):
    p, _ = make(tmp_path, fail_first={"T-03"})
    rid = to_contracts(p)
    p.run_until_idle(rid)
    rel = p.measured_reliability(min_results=1)
    assert "llm-standin" in rel and "claude-standin" not in rel
    from sqlalchemy import update
    from poa.store.db import tasks as task_table
    with p.store.engine.begin() as c:                              # ownership changes later must not move the history
        c.execute(update(task_table).where(task_table.c.id == f"{rid}:T-03").values(agent_id="claude-standin"))
    assert "claude-standin" not in p.measured_reliability(min_results=1)


def test_standin_writes_keep_line_endings(tmp_path):
    from poa.adapters import write_preserving_newlines
    lf, crlf, new = tmp_path / "lf.py", tmp_path / "crlf.py", tmp_path / "new.py"
    lf.write_bytes(b"a = 1\nb = 2\n")
    crlf.write_bytes(b"a = 1\r\nb = 2\r\n")
    write_preserving_newlines(lf, "a = 1\nb = 3\n")
    write_preserving_newlines(crlf, "a = 1\nb = 3\n")
    write_preserving_newlines(new, "x = 1\r\ny = 2\n")
    assert lf.read_bytes() == b"a = 1\nb = 3\n"
    assert crlf.read_bytes() == b"a = 1\r\nb = 3\r\n"
    assert new.read_bytes() == b"x = 1\ny = 2\n"
