"""Jira sync (delivery plan A2): ticket specs -> Jira issues, task status both ways, update / close after a change.

POA -> Jira (push, a reconciliation; safe to repeat):
  * one issue per task, created from the ticket spec (poa.skills.handoffs.jira_tickets). Before creating, POA looks
    for an issue that already carries the task's label `poa-<run>-<task>`, so a crash between "Jira created it" and
    "POA stored the key" never makes a duplicate;
  * the issue key is stored per task (artifact `jira:<task>`) and travels as X-POA-Ticket-Key (C1);
  * a new contract version (requirement change, retry with feedback) updates the issue and says why in a comment;
  * the task's state moves the issue (To Do / In Progress / In Review / Done); a superseded or cancelled task closes
    it with a comment.

Jira -> POA (webhook, or `pull`):
  * a person moving an issue to Won't Do / Cancelled / Rejected cancels the task (a human decision, recorded with the
    Jira user as the actor);
  * Done in Jira never verifies a task. POA's independent verification decides; POA comments on the issue instead.
  * changes POA made itself are recognised and ignored.

Backends (environment):
  POA_JIRA_URL + POA_JIRA_EMAIL + POA_JIRA_API_TOKEN   Jira Cloud / Data Center REST API v2 (wiki-markup bodies)
  POA_JIRA_AGENT_URL (+ POA_JIRA_AGENT_TOKEN)          the TDRF Jira Agent's HTTP API (proposed contract, below)
  POA_JIRA_STATUS_MAP                                  JSON overriding the status names, e.g. {"review": "QA"}

Proposed Jira Agent contract (until its owner publishes one): POST /tickets {spec} -> {"key"};
PUT /tickets/{key} {spec}; POST /tickets/{key}/status {"status", "comment"} -> {"ok"};
POST /tickets/{key}/comments {"body"}; GET /tickets/{key} -> {"key", "status"};
GET /tickets?label=<label> -> [{"key"}].
"""
from __future__ import annotations

import hashlib
import json
import os
import re
from typing import Protocol

import httpx

from . import correlation as c1

STATUS = {"todo": ["To Do", "Open", "Backlog", "Selected for Development"],
          "progress": ["In Progress", "In Development"],
          "review": ["In Review", "Review", "Code Review"],
          "blocked": ["Blocked", "On Hold"],
          "done": ["Done", "Closed", "Resolved"],
          "cancelled": ["Won't Do", "Cancelled", "Canceled", "Rejected", "Won't Fix"]}
STATE_TO = {"CREATED": "todo", "PLANNED": "todo", "AWAITING_APPROVAL": "todo", "APPROVED": "todo", "READY": "todo",
            "DISPATCHED": "progress", "RUNNING": "progress", "RETRYING": "progress", "FAILED": "progress",
            "COMPLETED": "review", "VERIFICATION_PENDING": "review", "BLOCKED": "blocked", "VERIFIED": "done",
            "CANCELLED": "cancelled", "SUPERSEDED": "cancelled", "REJECTED": "cancelled"}
CLOSED_STATES = {"CANCELLED", "SUPERSEDED", "REJECTED"}
LABEL = re.compile(r"^poa-(run-[0-9a-f]{6})-(t-\d{1,4})$")


class JiraError(Exception):
    pass


def task_label(rid: str, key: str) -> str:
    return f"poa-{rid.lower()}-{key.lower()}"


def statuses() -> dict[str, list[str]]:
    out = {k: list(v) for k, v in STATUS.items()}
    try:
        for k, v in json.loads(os.environ.get("POA_JIRA_STATUS_MAP", "") or "{}").items():
            if k in out:
                out[k] = [v] if isinstance(v, str) else list(v)
    except ValueError:
        pass
    return out


def bucket_of(status_name: str) -> str:
    s = status_name.strip().lower()
    for b, names in statuses().items():
        if s in (n.lower() for n in names):
            return b
    return ""


class JiraClient(Protocol):
    def find(self, label: str) -> str | None: ...
    def create(self, fields: dict, spec: dict) -> str: ...
    def update(self, key: str, fields: dict, spec: dict) -> None: ...
    def move(self, key: str, candidates: list[str]) -> str | None: ...    # the status it moved to, None if impossible
    def comment(self, key: str, body: str) -> None: ...
    def status(self, key: str) -> str: ...


# ---------------------------------------------------------------------------- backends
class JiraRest:
    """Jira REST API v2 (Cloud: e-mail + API token; Data Center: a personal access token as the API token with an
    empty e-mail)."""

    def __init__(self, url: str, email: str, token: str, timeout: float = 20.0):
        self.base = url.rstrip("/") + "/rest/api/2"
        auth = (email, token) if email else None
        headers = {"Accept": "application/json"} | ({} if email else {"Authorization": f"Bearer {token}"})
        self.http = httpx.Client(timeout=timeout, auth=auth, headers=headers)

    def _call(self, method: str, path: str, **kw) -> httpx.Response:
        kw.setdefault("headers", {}).update(c1.current().headers())
        r = self.http.request(method, self.base + path, **kw)
        if r.status_code >= 400:
            raise JiraError(f"Jira {method} {path} -> {r.status_code}: {r.text[:300]}")
        return r

    def find(self, label: str) -> str | None:
        issues = self._call("GET", "/search", params={"jql": f'labels = "{label}"', "fields": "status",
                                                      "maxResults": 1}).json().get("issues", [])
        return issues[0]["key"] if issues else None

    def create(self, fields: dict, spec: dict) -> str:
        return self._call("POST", "/issue", json={"fields": fields}).json()["key"]

    def update(self, key: str, fields: dict, spec: dict) -> None:
        body = {k: v for k, v in fields.items() if k not in ("project", "issuetype")}
        self._call("PUT", f"/issue/{key}", json={"fields": body})

    def move(self, key: str, candidates: list[str]) -> str | None:
        ts = self._call("GET", f"/issue/{key}/transitions").json().get("transitions", [])
        want = [c.lower() for c in candidates]
        for t in ts:
            if t.get("to", {}).get("name", "").lower() in want or t.get("name", "").lower() in want:
                self._call("POST", f"/issue/{key}/transitions", json={"transition": {"id": t["id"]}})
                return t.get("to", {}).get("name") or t.get("name")
        return None

    def comment(self, key: str, body: str) -> None:
        self._call("POST", f"/issue/{key}/comment", json={"body": body})

    def status(self, key: str) -> str:
        return self._call("GET", f"/issue/{key}", params={"fields": "status"}).json()["fields"]["status"]["name"]


class JiraAgentHttp:
    """The TDRF Jira Agent (Track A2 neighbour) over HTTP, using the proposed contract in this module's docstring."""

    def __init__(self, url: str, token: str = "", timeout: float = 20.0):
        self.base = url.rstrip("/")
        self.http = httpx.Client(timeout=timeout, headers={"Authorization": f"Bearer {token}"} if token else {})

    def _call(self, method: str, path: str, **kw) -> httpx.Response:
        kw.setdefault("headers", {}).update(c1.current().headers())
        r = self.http.request(method, self.base + path, **kw)
        if r.status_code >= 400:
            raise JiraError(f"Jira Agent {method} {path} -> {r.status_code}: {r.text[:300]}")
        return r

    def find(self, label: str) -> str | None:
        rows = self._call("GET", "/tickets", params={"label": label}).json()
        return rows[0]["key"] if rows else None

    def create(self, fields: dict, spec: dict) -> str:
        return self._call("POST", "/tickets", json=spec).json()["key"]

    def update(self, key: str, fields: dict, spec: dict) -> None:
        self._call("PUT", f"/tickets/{key}", json=spec)

    def move(self, key: str, candidates: list[str]) -> str | None:
        for name in candidates:
            if self._call("POST", f"/tickets/{key}/status", json={"status": name}).json().get("ok"):
                return name
        return None

    def comment(self, key: str, body: str) -> None:
        self._call("POST", f"/tickets/{key}/comments", json={"body": body})

    def status(self, key: str) -> str:
        return self._call("GET", f"/tickets/{key}").json().get("status", "")


def client_from_env() -> JiraClient | None:
    if os.environ.get("POA_JIRA_URL") and os.environ.get("POA_JIRA_API_TOKEN"):
        return JiraRest(os.environ["POA_JIRA_URL"], os.environ.get("POA_JIRA_EMAIL", ""), os.environ["POA_JIRA_API_TOKEN"])
    if os.environ.get("POA_JIRA_AGENT_URL"):
        return JiraAgentHttp(os.environ["POA_JIRA_AGENT_URL"], os.environ.get("POA_JIRA_AGENT_TOKEN", ""))
    return None


# ---------------------------------------------------------------------------- sync
def spec_hash(spec: dict) -> str:
    return hashlib.sha256(json.dumps(spec["fields"], sort_keys=True).encode()).hexdigest()[:16]


class JiraSync:
    ACTOR = "jira-sync"

    def __init__(self, p, client: JiraClient):
        self.p, self.client = p, client

    def link(self, rid: str, key: str) -> dict:
        return self.p._latest_dict(rid, f"jira:{key}") or {}

    def _save(self, rid: str, key: str, link: dict) -> None:
        self.p.store.put(rid, f"jira:{key}", link)

    def links(self, rid: str) -> dict[str, dict]:
        out = {}
        for t in self.p.store.tasks(rid):
            ln = self.link(rid, t["key"])
            if ln.get("issue_key"):
                out[t["key"]] = ln
        return out

    def push(self, rid: str) -> dict:
        """Make Jira match POA for every task of the run. Returns what changed."""
        from ..skills.handoffs import jira_tickets
        try:
            specs = jira_tickets(self.p, rid)
        except ValueError:
            return {"skipped": "no task contracts yet"}
        states = {t["key"]: t for t in self.p.store.tasks(rid)}
        changed: dict[str, list[str]] = {}
        names = statuses()
        for spec in specs:
            key = spec["poa"]["task_key"]
            row = states.get(key)
            if row is None:
                continue
            label = task_label(rid, key)
            spec["fields"]["labels"] = sorted({*spec["fields"].get("labels", []), label})
            link = self.link(rid, key)
            did: list[str] = []
            with c1.bound(c1.Correlation(rid, key, link.get("issue_key", "")).with_key("jira", spec_hash(spec), row["state"])):
                if not link.get("issue_key"):
                    if row["state"] in CLOSED_STATES:
                        continue                         # never open a ticket only to close it
                    issue = self.client.find(label)
                    if issue:
                        did.append(f"adopted existing {issue}")
                    else:
                        spec["poa"]["correlation"] = c1.Correlation(rid, key).as_dict()
                        issue = self.client.create(spec["fields"], spec)
                        did.append(f"created {issue}")
                    link = {"issue_key": issue, "spec_hash": spec_hash(spec), "contract_version": row["contract_version"],
                            "status_sent": "", "bucket_sent": "" if did[0].startswith("adopted") else "todo",
                            "closed": False}             # a new issue starts in the workflow's first (to-do) status
                    self._save(rid, key, link)
                elif link.get("spec_hash") != spec_hash(spec) and row["state"] not in CLOSED_STATES:
                    spec["poa"]["correlation"] = c1.Correlation(rid, key, link["issue_key"]).as_dict()
                    self.client.update(link["issue_key"], spec["fields"], spec)
                    why = (f"contract v{row['contract_version']}" if row["contract_version"] != link.get("contract_version")
                           else "the specification")
                    self.client.comment(link["issue_key"], f"Updated by POA ({rid}): {why} changed. The description above "
                                                           "is the current specification.")
                    link = {**link, "spec_hash": spec_hash(spec), "contract_version": row["contract_version"]}
                    self._save(rid, key, link)
                    did.append(f"updated {link['issue_key']}")
                want = STATE_TO.get(row["state"], "")
                if want and want != link.get("bucket_sent"):
                    moved = self.client.move(link["issue_key"], names[want])
                    if moved is None:
                        self.client.comment(link["issue_key"], f"POA ({rid}): task {key} is now {row['state']}; this "
                                                               f"issue has no transition to {'/'.join(names[want])}.")
                    if want == "cancelled":
                        self.client.comment(link["issue_key"], f"Closed by POA ({rid}): task {key} is {row['state']}.")
                    link = {**link, "bucket_sent": want, "status_sent": moved or link.get("status_sent", ""),
                            "closed": want == "cancelled"}
                    self._save(rid, key, link)
                    did.append(f"{link['issue_key']} -> {moved or 'no transition'} ({row['state']})")
            if did:
                changed[key] = did
                self.p.store.log_event(rid, f"task:{key}", self.ACTOR, "; ".join(did)[:500],
                                       {"issue_key": link.get("issue_key", "")})
        return {"changed": changed}

    # ------------------------------------------------------------------ Jira -> POA
    def on_issue_status(self, rid: str, key: str, issue_key: str, status_name: str, actor: str) -> str:
        """A person changed the issue's status in Jira. Returns what POA did."""
        link = self.link(rid, key)
        if not link or link.get("issue_key") != issue_key:
            return "ignored: this issue is not linked to the task"
        b = bucket_of(status_name)
        if status_name.lower() == (link.get("status_sent") or "").lower() or b == link.get("bucket_sent"):
            return "ignored: POA made this change"
        row = self.p.store.task(f"{rid}:{key}")
        if b == "cancelled":
            if row["state"] in CLOSED_STATES or row["state"] == "VERIFIED":
                return f"ignored: task is already {row['state']}"
            self.p.cancel_task(rid, key, f"jira:{actor}", f"moved to '{status_name}' in Jira ({issue_key})")
            self._save(rid, key, {**link, "bucket_sent": "cancelled", "status_sent": status_name, "closed": True})
            return "task cancelled"
        if b == "done" and row["state"] != "VERIFIED":
            self.client.comment(issue_key, f"POA ({rid}): task {key} is {row['state']} and has not passed POA's "
                                           "independent verification yet; Done in Jira does not verify it.")
            self.p.store.log_event(rid, f"task:{key}", f"jira:{actor}",
                                   f"{issue_key} moved to {status_name} in Jira; not verified by POA, so not accepted")
            return "not accepted: POA has not verified the task"
        self.p.store.log_event(rid, f"task:{key}", f"jira:{actor}", f"{issue_key} moved to {status_name} in Jira")
        return "recorded"

    def pull(self, rid: str) -> dict:
        """Read every linked issue's status (for hosts where Jira cannot call POA's webhook)."""
        out = {}
        for key, link in self.links(rid).items():
            if link.get("closed"):
                continue
            with c1.bound(c1.Correlation(rid, key, link["issue_key"])):
                out[key] = self.on_issue_status(rid, key, link["issue_key"], self.client.status(link["issue_key"]),
                                                "jira-poll")
        return out


def parse_webhook(body: dict) -> dict | None:
    """Jira's issue_updated webhook -> {run_id, task_key, issue_key, status, actor} (None: not a status change of a
    POA issue)."""
    issue = body.get("issue") or {}
    fields = issue.get("fields") or {}
    items = (body.get("changelog") or {}).get("items") or []
    change = next((i for i in items if i.get("field") == "status"), None)
    if not issue.get("key") or change is None:
        return None
    labels = fields.get("labels") or []
    m = next((LABEL.match(x) for x in labels if LABEL.match(x)), None)
    if not m:
        return None
    user = body.get("user") or {}
    return {"run_id": m.group(1).upper(), "task_key": m.group(2).upper(), "issue_key": issue["key"],
            "status": change.get("toString") or (fields.get("status") or {}).get("name", ""),
            "actor": (user.get("emailAddress") or user.get("displayName") or user.get("accountId") or "unknown")[:80]}
