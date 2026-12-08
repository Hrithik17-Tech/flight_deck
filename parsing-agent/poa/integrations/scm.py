"""Pull-request result bridge (delivery plan A3): pull-request, review and CI events -> C6 agent results.

The Build Agent works in the target repository: it pushes a branch `agent/<run>-<task>` (named in the ticket spec),
opens a pull request and lets CI run. This bridge listens to that repository's events and turns them into what POA
already understands:

  * pull request open + every CI check finished -> an AgentResult (C6) for the task: SUCCESS when CI is green, FAILED
    (with the failing checks as feedback) when not. POA then verifies it independently, as with any result;
  * a reviewer's "changes requested" -> feedback for a retry. A dispatched task fails with the review as the reason
    (recovery retries it with that feedback); a task POA already verified is reopened with a new contract version;
  * a pull request closed without merging, or merged, is recorded on the run.

The bridge only speaks for a task that is still waiting for its result (DISPATCHED). If the Build Agent posts its own
C6 result first, that one wins and the bridge's is ignored, so the two never double-count.

Accepted event formats (POST /api/integrations/scm/events, token scope scm:events):
  * GitHub webhooks: pull_request, pull_request_review, check_run, check_suite (X-GitHub-Event header);
  * AWS EventBridge: "CodeCommit Pull Request State Change", "CodeCommit Comment on Pull Request" (approval rules
    produce approval-state events), "CodeBuild Build State Change" with environment variables POA_BRANCH and
    optionally POA_CHECK_NAME;
  * the normalised form below (schema poa.scm_event/v1), for anything else - Repo Relay can send this directly.

    {"schema": "poa.scm_event/v1", "kind": "pull_request" | "review" | "check" | "checks_complete",
     "repo": "...", "branch": "agent/run-ab12cd-t-01", "pr_url": "...", "pr_number": "12", "head_sha": "...",
     "state": "open" | "merged" | "closed", "review": "approved" | "changes_requested" | "commented",
     "reviewer": "...", "body": "...", "check": {"name": "...", "status": "completed", "conclusion": "success",
     "url": "..."}, "request_id": "RUN-...", "task_key": "T-01"}

Which checks must finish: POA_SCM_REQUIRED_CHECKS (comma-separated names). Without it, POA waits for the CI system to
say every check is done (GitHub check_suite completed, a CodeBuild build finished, or a "checks_complete" event).
"""
from __future__ import annotations

import os
import re
import secrets

import httpx
from pydantic import BaseModel

from ..contracts.agent import AgentResult, CiCheck, EvidenceItem, PullRequestRef, TestRun
from . import correlation as c1

BRANCH = re.compile(r"(?:refs/heads/)?agent/(run-[0-9a-f]{6})-(t-\d{1,4})\b", re.I)
GREEN = {"success", "neutral", "skipped"}
MAX_DIFF = 400_000


class ScmEvent(BaseModel):
    kind: str
    repo: str = ""
    branch: str = ""
    pr_url: str = ""
    pr_number: str = ""
    head_sha: str = ""
    state: str = ""
    review: str = ""
    review_id: str = ""
    reviewer: str = ""
    body: str = ""
    check: CiCheck | None = None
    request_id: str = ""
    task_key: str = ""

    def target(self) -> tuple[str, str] | None:
        if self.request_id and self.task_key:
            return self.request_id.upper(), self.task_key.upper()
        m = BRANCH.search(self.branch or "")
        return (m.group(1).upper(), m.group(2).upper()) if m else None


# ---------------------------------------------------------------------------- event parsers
def parse(body: dict, headers) -> list[ScmEvent]:
    gh = headers.get("x-github-event") or headers.get("X-GitHub-Event")
    if gh:
        return _github(gh, body)
    if body.get("source", "").startswith("aws.") and "detail-type" in body:
        return _aws(body)
    if body.get("schema") == "poa.scm_event/v1":
        data = {k: v for k, v in body.items() if k != "schema"}
        return [ScmEvent.model_validate(data)]
    raise ValueError("unknown event format: send a GitHub webhook, an AWS EventBridge event or poa.scm_event/v1")


def _github(event: str, b: dict) -> list[ScmEvent]:
    repo = (b.get("repository") or {}).get("full_name", "")
    if event == "pull_request":
        pr = b.get("pull_request") or {}
        state = "merged" if pr.get("merged") else ("closed" if pr.get("state") == "closed" else "open")
        return [ScmEvent(kind="pull_request", repo=repo, branch=(pr.get("head") or {}).get("ref", ""),
                         pr_url=pr.get("html_url", ""), pr_number=str(pr.get("number", "")),
                         head_sha=(pr.get("head") or {}).get("sha", ""), state=state)]
    if event == "pull_request_review":
        pr, rv = b.get("pull_request") or {}, b.get("review") or {}
        return [ScmEvent(kind="review", repo=repo, branch=(pr.get("head") or {}).get("ref", ""),
                         pr_url=pr.get("html_url", ""), pr_number=str(pr.get("number", "")),
                         head_sha=(pr.get("head") or {}).get("sha", ""), review=(rv.get("state") or "").lower(),
                         review_id=str(rv.get("id", "")), reviewer=(rv.get("user") or {}).get("login", ""),
                         body=rv.get("body") or "")]
    if event == "check_run":
        cr = b.get("check_run") or {}
        prs = cr.get("pull_requests") or [{}]
        branch = (cr.get("check_suite") or {}).get("head_branch") or ((prs[0].get("head") or {}).get("ref", ""))
        return [ScmEvent(kind="check", repo=repo, branch=branch or "", head_sha=cr.get("head_sha", ""),
                         pr_number=str(prs[0].get("number", "")),
                         check=CiCheck(name=cr.get("name", "check"), status=cr.get("status", ""),
                                       conclusion=cr.get("conclusion") or "", url=cr.get("html_url", ""),
                                       summary=((cr.get("output") or {}).get("summary") or "")[:500]))]
    if event == "check_suite":
        cs = b.get("check_suite") or {}
        if cs.get("status") != "completed":
            return []
        return [ScmEvent(kind="checks_complete", repo=repo, branch=cs.get("head_branch") or "",
                         head_sha=cs.get("head_sha", ""))]
    return []


def _aws(b: dict) -> list[ScmEvent]:
    d, kind = b.get("detail") or {}, b.get("detail-type", "")
    if kind.startswith("CodeCommit Pull Request"):
        repo = (d.get("repositoryNames") or [""])[0]
        merged = str(d.get("isMerged", "")).lower() == "true"
        state = "merged" if merged else ("closed" if d.get("pullRequestStatus") == "Closed" else "open")
        out = [ScmEvent(kind="pull_request", repo=repo, branch=d.get("sourceReference", ""), head_sha=d.get("sourceCommit", ""),
                        pr_number=str(d.get("pullRequestId", "")), state=state,
                        pr_url=f"codecommit://{repo}/pull-requests/{d.get('pullRequestId', '')}")]
        if d.get("event") == "pullRequestApprovalStateChanged":
            out.append(ScmEvent(kind="review", repo=repo, branch=d.get("sourceReference", ""),
                                pr_number=str(d.get("pullRequestId", "")), head_sha=d.get("sourceCommit", ""),
                                review="approved" if d.get("approvalStatus") == "APPROVE" else "changes_requested",
                                review_id=f"{d.get('pullRequestId')}:{d.get('revisionId', '')}:{d.get('approvalStatus')}",
                                reviewer=(d.get("callerUserArn") or "").rsplit("/", 1)[-1]))
        return out
    if kind == "CodeCommit Comment on Pull Request":
        return []                                  # comments alone are not a review decision
    if kind == "CodeBuild Build State Change":
        env = {e.get("name"): e.get("value") for e in
               ((d.get("additional-information") or {}).get("environment") or {}).get("environment-variables") or []}
        branch = env.get("POA_BRANCH", "")
        status = d.get("build-status", "")
        conclusion = {"SUCCEEDED": "success", "FAILED": "failure", "STOPPED": "cancelled", "FAULT": "failure",
                      "TIMED_OUT": "timed_out"}.get(status, "")
        check = CiCheck(name=env.get("POA_CHECK_NAME") or d.get("project-name", "codebuild"),
                        status="completed" if conclusion else "in_progress", conclusion=conclusion,
                        url=(d.get("additional-information") or {}).get("logs", {}).get("deep-link", ""))
        ev = [ScmEvent(kind="check", branch=branch, head_sha=(d.get("additional-information") or {}).get("source-version", ""),
                       check=check)]
        if conclusion and not os.environ.get("POA_SCM_REQUIRED_CHECKS"):
            ev.append(ScmEvent(kind="checks_complete", branch=branch, head_sha=ev[0].head_sha))
        return ev
    return []


# ---------------------------------------------------------------------------- the bridge
class PullRequestBridge:
    ACTOR = "pr-bridge"

    def __init__(self, p, diff_fetcher=None):
        self.p = p
        self.diff_fetcher = diff_fetcher or fetch_github_diff

    def state(self, rid: str, key: str) -> dict:
        return self.p._latest_dict(rid, f"pr:{key}") or {}

    def handle(self, ev: ScmEvent) -> dict:
        target = ev.target()
        if target is None:
            return {"applied": False, "detail": f"branch '{ev.branch}' is not a POA task branch (agent/<run>-<task>)"}
        rid, key = target
        try:
            row = self.p.store.task(f"{rid}:{key}")
        except Exception:
            return {"applied": False, "detail": f"no task {rid}:{key}"}
        with c1.bound(c1.for_task(self.p, rid, key)):
            st = self._merge(rid, key, row, ev)
            outcome = self._act(rid, key, row, st, ev)
        return {"applied": True, "run_id": rid, "task_key": key, "detail": outcome}

    def _merge(self, rid: str, key: str, row: dict, ev: ScmEvent) -> dict:
        st = self.state(rid, key)
        pr = dict(st.get("pr") or {})
        if ev.head_sha and ev.head_sha != st.get("head_sha"):
            if ev.kind in ("pull_request", "review") or not st.get("head_sha"):
                st = {**st, "head_sha": ev.head_sha, "checks": {}, "checks_complete": False}
        if ev.pr_url:
            pr["url"] = ev.pr_url
        for f in ("repo", "branch", "pr_number", "head_sha", "state"):
            v = getattr(ev, f)
            if v:
                pr["number" if f == "pr_number" else f] = v
        if ev.review in ("approved", "changes_requested"):
            pr["review"] = ev.review
        checks = dict(st.get("checks") or {})
        if ev.check and (not ev.head_sha or ev.head_sha == st.get("head_sha")):
            checks[ev.check.name] = ev.check.model_dump()
        complete = bool(st.get("checks_complete")) or (ev.kind == "checks_complete"
                                                        and (not ev.head_sha or ev.head_sha == st.get("head_sha")))
        st = {**st, "pr": pr, "checks": checks, "checks_complete": complete,
              "contract_version": st.get("contract_version", row["contract_version"])}
        self.p.store.put(rid, f"pr:{key}", st)
        return st

    @staticmethod
    def _checks_done(st: dict) -> bool:
        checks = st.get("checks") or {}
        required = [c.strip() for c in os.environ.get("POA_SCM_REQUIRED_CHECKS", "").split(",") if c.strip()]
        if required:
            return all(checks.get(n, {}).get("status") == "completed" for n in required)
        return bool(st.get("checks_complete")) and all(c.get("status") == "completed" for c in checks.values())

    def _act(self, rid: str, key: str, row: dict, st: dict, ev: ScmEvent) -> str:
        pr = st.get("pr") or {}
        if ev.kind == "pull_request" and ev.state in ("merged", "closed"):
            self.p.store.log_event(rid, f"task:{key}", self.ACTOR, f"pull request {pr.get('url', '')} {ev.state}"
                                   + (" (by a person; agents never merge)" if ev.state == "merged" else " without merging"))
            return f"pull request {ev.state}: recorded"
        if ev.kind == "review" and ev.review == "changes_requested":
            return self._changes_requested(rid, key, row, st, ev)
        if ev.kind == "review":
            self.p.store.log_event(rid, f"task:{key}", f"reviewer:{ev.reviewer or 'unknown'}",
                                   f"review {ev.review or 'comment'} on {pr.get('url', '')}")
            return "review recorded"
        if row["state"] != "DISPATCHED":
            return f"recorded (task is {row['state']}, not waiting for a result)"
        if not pr.get("url") or pr.get("state", "open") != "open" or not self._checks_done(st):
            return "recorded (waiting for the pull request and every CI check)"
        sent = f"{row['contract_version']}:{st.get('head_sha', '')}"
        if st.get("result_sent") == sent:
            return "result already delivered for this commit"
        result = self.result(rid, key, row, st)
        self.p.integrations.deliver_result(rid, key, result, via=self.ACTOR)
        self.p.store.put(rid, f"pr:{key}", {**st, "result_sent": sent})
        return f"C6 result delivered: {result.status.value}"

    def result(self, rid: str, key: str, row: dict, st: dict) -> AgentResult:
        pr = st.get("pr") or {}
        checks = [CiCheck.model_validate(c) for c in (st.get("checks") or {}).values()]
        red = [c for c in checks if c.conclusion not in GREEN]
        evidence = [EvidenceItem(kind="note", description="pull request", content=pr.get("url", ""))]
        changes = []
        diff = ""
        try:
            diff = self.diff_fetcher(pr) or ""
        except Exception as e:  # the result still goes through; verification reports the missing diff
            evidence.append(EvidenceItem(kind="note", description="diff not fetched", content=str(e)[:300]))
        if diff:
            evidence.append(EvidenceItem(kind="diff", description="pull request diff", content=diff[:MAX_DIFF]))
            for path in sorted(set(re.findall(r"^\+\+\+ b/(.+)$", diff, re.M))):
                changes.append({"path": path, "change_type": "modified", "summary": "changed in the pull request"})
        return AgentResult(
            task_id=row["id"], contract_version=row["contract_version"], agent_id=row["agent_id"] or "build-agent",
            agent_version="pr-bridge", execution_id=f"pr-{pr.get('number', '')}-{(st.get('head_sha') or '')[:10]}"
                                                    or secrets.token_hex(4),
            status="SUCCESS" if not red else "FAILED",
            summary=(f"pull request {pr.get('url', '')}: {len(checks)} CI checks green" if not red
                     else f"pull request {pr.get('url', '')}: CI failing ({', '.join(c.name for c in red)})"),
            detailed_result="\n".join(f"{c.name}: {c.conclusion or c.status} {c.url} {c.summary}" for c in checks)[:4000],
            evidence=evidence, code_changes=changes,
            tests_performed=[TestRun(name=c.name, command="CI", outcome="passed" if c.conclusion in GREEN else "failed",
                                     output_excerpt=c.summary[:500]) for c in checks],
            errors=[f"CI check {c.name} {c.conclusion}: {c.summary[:300]} {c.url}" for c in red],
            failure_category="" if not red else "EXECUTION",
            request_id=rid, task_key=key, branch=pr.get("branch", ""),
            pull_request=PullRequestRef(url=pr.get("url", ""), number=str(pr.get("number", "")), repo=pr.get("repo", ""),
                                        branch=pr.get("branch", ""), head_sha=st.get("head_sha", ""),
                                        state=pr.get("state", "open"), review=pr.get("review", "")),
            ci_checks=checks)

    def _changes_requested(self, rid: str, key: str, row: dict, st: dict, ev: ScmEvent) -> str:
        seen = set(st.get("reviews_handled") or [])
        rid_key = ev.review_id or f"{ev.reviewer}:{ev.head_sha}:{ev.body[:40]}"
        if rid_key in seen:
            return "review already handled"
        self.p.store.put(rid, f"pr:{key}", {**st, "reviews_handled": sorted(seen | {rid_key})})
        who = f"reviewer:{ev.reviewer or 'unknown'}"
        feedback = (f"Pull-request review by {ev.reviewer or 'a reviewer'} requested changes on "
                    f"{(st.get('pr') or {}).get('url', '')}: {ev.body.strip() or '(no comment given)'}")[:3000]
        from ..contracts import DecisionKind
        self.p._decide(rid, f"task:{key}", DecisionKind.CHANGES_REQUESTED, who, feedback[:2000])
        state = row["state"]
        if state == "DISPATCHED":
            result = AgentResult.model_validate({**self.result(rid, key, row, st).model_dump(mode="json"),
                                                 "status": "FAILED", "failure_category": "EXECUTION",
                                                 "summary": "review requested changes", "errors": [feedback],
                                                 "detailed_result": feedback})
            self.p.integrations.deliver_result(rid, key, result, via=self.ACTOR)
            return "review delivered as a failed result: recovery retries with the reviewer's feedback"
        if state in ("VERIFIED", "VERIFICATION_PENDING"):
            self.p.reopen_task(rid, key, who, feedback)
            return "task reopened with the reviewer's feedback"
        self.p.store.log_event(rid, f"task:{key}", who, f"changes requested while the task is {state}: {feedback[:400]}")
        return f"recorded (task is {state})"


def fetch_github_diff(pr: dict) -> str:
    """The pull request's unified diff from GitHub (POA_GITHUB_TOKEN for private repositories)."""
    m = re.match(r"https://github\.com/([^/]+/[^/]+)/pull/(\d+)", pr.get("url", ""))
    if not m:
        return ""
    headers = {"Accept": "application/vnd.github.diff", "User-Agent": "poa-pr-bridge"}
    if os.environ.get("POA_GITHUB_TOKEN"):
        headers["Authorization"] = f"Bearer {os.environ['POA_GITHUB_TOKEN']}"
    r = httpx.get(f"https://api.github.com/repos/{m.group(1)}/pulls/{m.group(2)}", headers=headers, timeout=20)
    if r.status_code != 200:
        raise RuntimeError(f"GitHub answered {r.status_code} for the diff")
    return r.text[:MAX_DIFF]
