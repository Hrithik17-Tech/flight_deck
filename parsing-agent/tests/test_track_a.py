"""Track A of the delivery plan: C1 correlation, scoped agent tokens, Jira sync, pull-request result bridge,
Flight Control gate adapter (C7) and the CodeCommit reader."""
from __future__ import annotations

import io
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from poa.contracts import AgentResult
from poa.server import create_app
from test_execution import DEMO, INPUTS, make, to_contracts


# ---------------------------------------------------------------------------- fakes
class FakeJira:
    def __init__(self):
        self.issues: dict[str, dict] = {}
        self.comments: dict[str, list[str]] = {}
        self.calls: list[str] = []
        self.n = 0

    def find(self, label):
        return next((k for k, i in self.issues.items() if label in i["fields"].get("labels", [])), None)

    def create(self, fields, spec):
        self.n += 1
        key = f"TDRF-{self.n}"
        self.issues[key] = {"fields": dict(fields), "status": "To Do", "spec": spec}
        self.calls.append(f"create {key}")
        return key

    def update(self, key, fields, spec):
        self.issues[key]["fields"] = dict(fields)
        self.calls.append(f"update {key}")

    def move(self, key, candidates):
        target = candidates[0]
        if target == "Blocked":
            return None                                        # this workflow has no Blocked status
        self.issues[key]["status"] = target
        self.calls.append(f"move {key} {target}")
        return target

    def comment(self, key, body):
        self.comments.setdefault(key, []).append(body)

    def status(self, key):
        return self.issues[key]["status"]


def handoff_agent(p):
    for a in p.agents:
        if a.id == "llm-standin":
            a.available = False
        if a.id == "claude-standin":
            a.available = True


# ---------------------------------------------------------------------------- C1 + agent tokens
def test_correlation_headers_and_scoped_agent_tokens(tmp_path, monkeypatch):
    monkeypatch.setenv("POA_DASHBOARD_USERS", "admin:admintoken")
    monkeypatch.setenv("POA_AGENT_TOKEN", "shared-secret")
    p, _ = make(tmp_path)
    rid = to_contracts(p)
    client = TestClient(create_app(p, start_worker=False))
    admin = {"Authorization": "Bearer admintoken"}

    r = client.get(f"/api/runs/{rid}", headers=admin)
    assert r.status_code == 200 and r.headers["X-POA-Request-Id"] == rid and r.headers["X-POA-Contract"] == "poa.c1/v1"

    build = client.post("/api/agent-tokens", json={"name": "build-agent", "scopes": ["result:write", "handoff:read"]},
                        headers=admin).json()["token"]
    kg = client.post("/api/agent-tokens", json={"name": "kg-team", "scopes": ["hub"]}, headers=admin).json()["token"]
    assert client.post("/api/agent-tokens", json={"name": "x", "scopes": ["root"]}, headers=admin).status_code == 422
    # scopes are enforced, and the token (not a header) names the caller
    assert client.post("/api/hub/redactor", json={"input": {"text": "hi"}},
                       headers={"Authorization": f"Bearer {build}"}).status_code == 403
    ok = client.post("/api/hub/redactor", json={"input": {"text": "hi"}},
                     headers={"Authorization": f"Bearer {kg}", "X-POA-Agent": "pretending-to-be-mochi"})
    assert ok.status_code == 200
    callers = next(s for s in client.get("/api/hub", headers=admin).json() if s["id"] == "redactor")
    assert "agent:kg-team" in str(callers) and "pretending" not in str(callers)
    r = client.get(f"/api/runs/{rid}/handoff/context/T-01.md", headers={"Authorization": f"Bearer {build}"})
    assert r.status_code == 200 and r.headers["X-POA-Task-Key"] == "T-01"
    # agents cannot manage tokens; a bad token gets nothing
    assert client.get("/api/agent-tokens", headers={"Authorization": f"Bearer {kg}"}).status_code == 401
    assert client.post("/api/hub/redactor", json={"input": {"text": "x"}},
                       headers={"Authorization": "Bearer nope"}).status_code == 401
    # C1 mismatch on a result is refused before it reaches the run
    bad = AgentResult(task_id=f"{rid}:T-01", contract_version=1, agent_id="a", agent_version="1", execution_id="e",
                      status="SUCCESS", summary="", detailed_result="", request_id="RUN-000000")
    r = client.post(f"/api/runs/{rid}/tasks/T-01/result", json=bad.model_dump(mode="json"),
                    headers={"Authorization": f"Bearer {build}"})
    assert r.status_code == 409
    assert client.post(f"/api/runs/{rid}/tasks/T-01/result", json=bad.model_dump(mode="json"),
                       headers={"Authorization": f"Bearer {kg}"}).status_code == 403
    # the shared token keeps working until retired; a revoked token stops at once
    assert client.post("/api/hub/redactor", json={"input": {"text": "x"}},
                       headers={"Authorization": "Bearer shared-secret"}).status_code == 200
    monkeypatch.setenv("POA_AGENT_TOKEN_RETIRED", "1")
    p.agent_auth.forget()
    assert client.post("/api/hub/redactor", json={"input": {"text": "x"}},
                       headers={"Authorization": "Bearer shared-secret"}).status_code == 401
    assert client.delete("/api/agent-tokens/kg-team", headers=admin).status_code == 200
    assert client.post("/api/hub/redactor", json={"input": {"text": "x"}},
                       headers={"Authorization": f"Bearer {kg}"}).status_code == 401
    listing = client.get("/api/agent-tokens", headers=admin).json()
    assert {t["name"] for t in listing["tokens"]} == {"build-agent", "kg-team"} and "token_sha256" not in str(listing)


# ---------------------------------------------------------------------------- Jira
def test_jira_sync_creates_moves_updates_closes_and_never_duplicates(tmp_path):
    p, _ = make(tmp_path)
    handoff_agent(p)
    rid = to_contracts(p)
    jira = FakeJira()
    p.integrations.use_jira(jira)
    first = p.integrations.jira.push(rid)
    keys = [t["key"] for t in p.store.tasks(rid)]
    assert len(jira.issues) == len(keys) and all(f"created" in " ".join(v) for v in first["changed"].values())
    issue = p._latest_dict(rid, "jira:T-01")["issue_key"]
    assert f"poa-{rid.lower()}-t-01" in jira.issues[issue]["fields"]["labels"]
    assert p.integrations.jira.push(rid)["changed"] == {}                   # nothing new: nothing sent
    # a crash after Jira created the issue but before POA stored the key: the label finds it, no duplicate
    p.store.put(rid, "jira:T-02", {})
    again = p.integrations.jira.push(rid)
    assert "adopted existing" in " ".join(again["changed"]["T-02"]) and len(jira.issues) == len(keys)
    # dispatch moves the issue; the ticket spec carries the Jira key from now on (C1)
    p.tick(rid)
    p.integrations.jira.push(rid)
    assert jira.issues[issue]["status"] == "In Progress"
    spec = p.hub.invoke("jira-ticket-writer", {"run_id": rid})["tickets"][0]
    assert spec["poa"]["correlation"]["ticket_key"] == issue
    # a person cancels in Jira -> the task is cancelled, recorded with the Jira user as actor
    t3 = p._latest_dict(rid, "jira:T-03")["issue_key"]
    body = {"webhookEvent": "jira:issue_updated", "user": {"emailAddress": "lead@acme.com"},
            "issue": {"key": t3, "fields": {"labels": [f"poa-{rid.lower()}-t-03"], "status": {"name": "Won't Do"}}},
            "changelog": {"items": [{"field": "status", "fromString": "To Do", "toString": "Won't Do"}]}}
    client = TestClient(create_app(p, start_worker=False))
    r = client.post("/api/integrations/jira/webhook", json=body).json()
    assert r["detail"] == "task cancelled" and p.store.task(f"{rid}:T-03")["state"] == "CANCELLED"
    assert any(e["actor"] == "jira:lead@acme.com" for e in p.store.events(rid))
    assert client.post("/api/integrations/jira/webhook", json=body).json()["detail"].startswith("ignored")
    # Done in Jira does not verify anything
    done = {**body, "issue": {"key": issue, "fields": {"labels": [f"poa-{rid.lower()}-t-01"]}},
            "changelog": {"items": [{"field": "status", "toString": "Done"}]}}
    assert "not accepted" in client.post("/api/integrations/jira/webhook", json=done).json()["detail"]
    assert p.store.task(f"{rid}:T-01")["state"] != "VERIFIED" and "independent verification" in jira.comments[issue][-1]


# ---------------------------------------------------------------------------- pull requests and CI
def _gh_pr(rid, key, sha="abc123", action="opened", merged=False, state="open"):
    return {"action": action, "repository": {"full_name": "acme/leave"},
            "pull_request": {"number": 7, "html_url": "https://github.com/acme/leave/pull/7", "state": state,
                             "merged": merged, "head": {"ref": f"agent/{rid.lower()}-{key.lower()}", "sha": sha}}}


def test_pull_request_bridge_turns_ci_into_results_and_reviews_into_retries(tmp_path):
    p, _ = make(tmp_path)
    handoff_agent(p)
    rid = to_contracts(p)
    p.tick(rid)
    assert p.store.task(f"{rid}:T-01")["state"] == "DISPATCHED"
    diff = "--- /dev/null\n+++ b/app/leave_half_day.py\n@@ -0,0 +1 @@\n+HALF_DAY = 0.5\n"
    p.integrations.use_bridge(diff_fetcher=lambda pr: diff)
    client = TestClient(create_app(p, start_worker=False))
    gh = lambda event, body: client.post("/api/integrations/scm/events", json=body, headers={"X-GitHub-Event": event}).json()
    branch = f"agent/{rid.lower()}-t-01"
    assert "not a POA task branch" in gh("pull_request", {**_gh_pr(rid, "T-01"), "pull_request": {
        **_gh_pr(rid, "T-01")["pull_request"], "head": {"ref": "feature/x", "sha": "1"}}})["results"][0]["detail"]
    assert "waiting" in gh("pull_request", _gh_pr(rid, "T-01"))["results"][0]["detail"]
    run = {"repository": {"full_name": "acme/leave"}, "check_run": {
        "name": "unit-tests", "status": "completed", "conclusion": "success", "head_sha": "abc123",
        "html_url": "https://ci/1", "check_suite": {"head_branch": branch}, "pull_requests": [{"number": 7}],
        "output": {"summary": "42 passed"}}}
    assert "waiting" in gh("check_run", run)["results"][0]["detail"]          # the suite has not said it is done
    res = gh("check_suite", {"repository": {"full_name": "acme/leave"},
                             "check_suite": {"status": "completed", "head_branch": branch, "head_sha": "abc123"}})
    assert res["results"][0]["detail"] == "C6 result delivered: SUCCESS"
    again = gh("check_suite", {"repository": {"full_name": "acme/leave"}, "check_suite": {
        "status": "completed", "head_branch": branch, "head_sha": "abc123"}})["results"][0]["detail"]
    assert "already delivered" in again or "not waiting for a result" in again      # never a second result
    p.tick(rid)                                                                # collect + verify, as for any result
    stored = p.store.get(rid, "result:T-01", AgentResult)
    assert stored.pull_request.url.endswith("/pull/7") and stored.ci_checks[0].conclusion == "success"
    assert stored.request_id == rid and stored.code_changes[0].path == "app/leave_half_day.py"
    assert p.store.task(f"{rid}:T-01")["state"] != "DISPATCHED"
    # a reviewer asks for changes on another dispatched task -> failed result with the review as feedback
    t2 = next(t for t in p.store.tasks(rid) if t["state"] == "DISPATCHED" and t["key"] != "T-01")
    review = {"repository": {"full_name": "acme/leave"}, "review": {"id": 99, "state": "CHANGES_REQUESTED",
              "user": {"login": "meera"}, "body": "Use the leave policy table, not a constant."},
              "pull_request": _gh_pr(rid, t2["key"], sha="def456")["pull_request"]}
    out = gh("pull_request_review", review)["results"][0]["detail"]
    assert "failed result" in out
    assert gh("pull_request_review", review)["results"][0]["detail"] == "review already handled"
    p.tick(rid)
    p.tick(rid)
    row = p.store.task(t2["id"])
    assert row["state"] in ("RETRYING", "DISPATCHED") and row["contract_version"] == 2
    contract = p._latest_dict(rid, f"contract:{t2['key']}")
    assert "leave policy table" in " ".join(contract["previous_attempts"])
    from poa.contracts import Decision
    assert any(d.actor == "reviewer:meera" and d.kind.value == "CHANGES_REQUESTED"
               for d in p.store.get_all(rid, "decision", Decision))


def test_normalised_and_codebuild_events_and_a_red_ci(tmp_path, monkeypatch):
    p, _ = make(tmp_path)
    handoff_agent(p)
    rid = to_contracts(p)
    p.tick(rid)
    p.integrations.use_bridge(diff_fetcher=lambda pr: "")
    client = TestClient(create_app(p, start_worker=False))
    branch = f"agent/{rid.lower()}-t-01"
    ev = {"schema": "poa.scm_event/v1", "kind": "pull_request", "branch": branch, "pr_url": "codecommit://leave/pull-requests/3",
          "pr_number": "3", "head_sha": "c0ffee", "state": "open"}
    client.post("/api/integrations/scm/events", json=ev)
    build = {"source": "aws.codebuild", "detail-type": "CodeBuild Build State Change",
             "detail": {"build-status": "FAILED", "project-name": "leave-ci", "additional-information": {
                 "source-version": "c0ffee", "environment": {"environment-variables": [
                     {"name": "POA_BRANCH", "value": branch}]}}}}
    out = client.post("/api/integrations/scm/events", json=build).json()
    assert out["results"][-1]["detail"] == "C6 result delivered: FAILED"
    # the background worker may already have collected the parked result; read it from wherever it is now
    import time
    parked = None
    for _ in range(50):                                     # between "inbox cleared" and "result stored" there is a gap
        parked = (p._latest_dict(rid, "inbox:T-01") or {}).get("result") or p._latest_dict(rid, "result:T-01")
        if parked:
            break
        time.sleep(.1)
    assert parked["status"] == "FAILED" and "leave-ci" in parked["errors"][0]


# ---------------------------------------------------------------------------- Flight Control (C7)
def test_flight_control_gate_events_both_ways_and_step_functions_token(tmp_path, monkeypatch):
    monkeypatch.setenv("POA_DASHBOARD_USERS", "admin:admintoken")
    p, _ = make(tmp_path)
    sent, returned = [], []
    p.integrations.use_flight_control(send=sent.append, task_callback=lambda tok, ok, out: returned.append((tok, ok)))
    rid = p.start("Leave", [INPUTS / "leave-enhancements-brd.md", INPUTS / "hr-sync-meeting.vtt"], [], DEMO)
    p.advance(rid)
    assert p.store.run(rid)["status"] == "AWAITING_CLARIFICATION"
    p.integrations.sync(rid, force=True)
    assert {(e["gate_id"], e["status"]) for e in sent} == {("POA-INTAKE", "PASSED"), ("POA-A", "WAITING")}
    assert all(e["schema"] == "poa.gate_event/v1" and e["correlation"]["request_id"] == rid for e in sent)
    n = len(sent)
    p.integrations.sync(rid, force=True)
    assert len(sent) == n                                                     # nothing changed: nothing re-sent

    client = TestClient(create_app(p, start_worker=False))
    admin = {"Authorization": "Bearer admintoken"}
    fc = client.post("/api/agent-tokens", json={"name": "flight-control", "scopes": ["gates"]}, headers=admin).json()["token"]
    auth = {"Authorization": f"Bearer {fc}"}
    url = "/api/integrations/flight-control/gates"
    assert client.post(url, json={"gate_id": "POA-B", "request_id": rid, "decision": "WAIT", "task_token": "tok-1"},
                       headers=auth).status_code == 200
    r = client.post(url, json={"gate_id": "POA-A", "request_id": rid, "decision": "ANSWERED", "decided_by": "agent:bot",
                               "answers": "5 days"}, headers=auth)
    assert r.status_code == 409 and "person" in r.json()["detail"]
    r = client.post(url, json={"gate_id": "POA-A", "request_id": rid, "decision": "ANSWERED", "decided_by": "priya@acme.com",
                               "answers": "Threshold is 5 working days."}, headers=auth)
    assert r.status_code == 200 and "re-analysis" in r.json()["detail"]
    p.advance(rid)
    assert p.store.run(rid)["status"] == "AWAITING_PLAN_APPROVAL"
    r = client.post(url, json={"gate_id": "POA-B", "request_id": rid, "decision": "APPROVED", "decided_by": "alice@acme.com"},
                    headers=auth)
    assert r.status_code == 200 and p.store.run(rid)["status"] in ("CONTRACTS_ISSUED", "EXECUTING")
    assert returned == [("tok-1", True)]                                       # Step Functions resumes once
    passed = [e for e in sent if e["gate_id"] == "POA-B" and e["status"] == "PASSED"]
    assert passed and passed[-1]["decided_by"] == "alice@acme.com via flight-control"
    # another pipeline gate: recorded, nothing changes; a stale decision is refused
    r = client.post(url, json={"gate_id": "G3-UAT", "request_id": rid, "decision": "APPROVED", "decided_by": "qa@acme.com"},
                    headers=auth)
    assert r.json()["applied"] is False and any(e["subject"] == "gate:G3-UAT" for e in p.store.events(rid))
    assert client.post(url, json={"gate_id": "POA-B", "request_id": rid, "decision": "APPROVED", "decided_by": "bob@acme.com"},
                       headers=auth).status_code == 409
    assert client.post(url, json={"gate_id": "POA-B", "request_id": rid, "decision": "APPROVED", "decided_by": "x@y"},
                       headers=admin).status_code in (200, 409)                # a logged-in user may relay too


# ---------------------------------------------------------------------------- CodeCommit
class FakeCodeCommit:
    def __init__(self, files: dict[str, bytes]):
        self.files = files

    def get_repository(self, repositoryName):
        return {"repositoryMetadata": {"defaultBranch": "dev"}}

    def get_branch(self, repositoryName, branchName):
        assert branchName == "dev"
        return {"branch": {"commitId": "f00dfeed" * 5}}

    def get_folder(self, repositoryName, commitSpecifier, folderPath):
        prefix = folderPath.strip("/")
        subs, files = set(), []
        for path in self.files:
            rel = path[len(prefix) + 1:] if prefix else path
            if prefix and not path.startswith(prefix + "/"):
                continue
            if "/" in rel:
                subs.add(f"/{prefix}/{rel.split('/')[0]}".replace("//", "/"))
            else:
                files.append({"absolutePath": "/" + path, "blobId": path})
        return {"subFolders": [{"absolutePath": s} for s in sorted(subs)], "files": files}

    def get_blob(self, repositoryName, blobId):
        return {"content": self.files[blobId]}


def test_codecommit_snapshot_and_repo_context(tmp_path):
    from poa.intel.codecommit import from_codecommit, repo_context
    from poa.intel.archive import ArchiveError
    files = {"src/Leave/LeaveService.cs": b"public class LeaveService { }",
             "repo-context.md": b"# Leave portal\nApprovals live in src/Leave/LeaveService.cs",
             "node_modules/x/index.js": b"skip me", "logo.png": b"\x89PNG"}
    arch = from_codecommit("codecommit://leave-portal", client=FakeCodeCommit(files))
    names = zipfile.ZipFile(io.BytesIO(arch.data)).namelist()
    assert sorted(names) == ["repo-context.md", "src/Leave/LeaveService.cs"]
    assert arch.source == "codecommit:leave-portal@dev" and arch.commit.startswith("f00dfeed")
    with pytest.raises(ArchiveError):
        from_codecommit("https://example.com/x", client=FakeCodeCommit(files))
    p, _ = make(tmp_path)
    rid = p.start("Leave", [INPUTS / "leave-enhancements-brd.md"], [], None, project_archive=arch)
    root = Path(p.store.run(rid)["project_root"])
    assert repo_context(root)[0] == "repo-context.md"
    p.advance(rid)
    p.clarify(rid, "Threshold is 5 working days.", "priya")
    p.advance(rid)
    gap = p._latest_dict(rid, "gap")
    assert gap["profile"]["revision"] == f"codecommit:{'f00dfeed' * 5}"
    assert any("Context Agent summary repo-context.md" in e["reason"] for e in p.store.events(rid))


def test_review_reopens_a_verified_task_with_the_feedback(tmp_path):
    from poa.integrations.scm import ScmEvent
    p, _ = make(tmp_path)
    rid = to_contracts(p)
    p.run_until_idle(rid)
    t = next(t for t in p.store.tasks(rid) if t["state"] == "VERIFIED")
    ev = ScmEvent(kind="review", branch=f"agent/{rid.lower()}-{t['key'].lower()}", review="changes_requested",
                  review_id="r1", reviewer="meera", body="Rename the column to half_day_type.")
    out = p.integrations.bridge.handle(ev)
    assert out["detail"] == "task reopened with the reviewer's feedback"
    row = p.store.task(t["id"])
    assert row["state"] == "RETRYING" and row["contract_version"] == t["contract_version"] + 1
    assert p.store.run(rid)["status"] == "EXECUTING"
    assert "half_day_type" in p._latest_dict(rid, f"contract:{t['key']}")["previous_attempts"][-1]
