"""Read-only Jira status tracking: POA follows the tickets the Jira agent created (status, assignee), and never writes.

Who writes to Jira: only the Jira agent (Dhruv Patel), and only on a person's yes for each ticket. POA must never
create, edit, move or close an issue, so this module has exactly one HTTP call, a GET, and no other method.

Settings (separate names on purpose: the POA_JIRA_* names would switch on POA's own write sync in
poa/integrations/jira.py, which the team pipeline must not use):
  POA_JIRA_READ_URL      the Jira site, e.g. https://<site>.atlassian.net
  POA_JIRA_READ_EMAIL    the account of the token
  POA_JIRA_READ_TOKEN    an Atlassian API token (a read-only service account is best)
  POA_JIRA_READ_MINUTES  how often to read each request's tickets (default 15)
"""
from __future__ import annotations

import os
import re

import httpx

KEY = re.compile(r"^[A-Z][A-Z0-9_]+-\d+$")


def configured() -> bool:
    return bool(os.environ.get("POA_JIRA_READ_URL") and os.environ.get("POA_JIRA_READ_TOKEN"))


def every_seconds() -> float:
    return float(os.environ.get("POA_JIRA_READ_MINUTES", "15")) * 60


class JiraReader:
    def __init__(self, http: httpx.Client | None = None):
        self.base = os.environ.get("POA_JIRA_READ_URL", "").rstrip("/")
        self.auth = (os.environ.get("POA_JIRA_READ_EMAIL", ""), os.environ.get("POA_JIRA_READ_TOKEN", ""))
        self.http = http or httpx.Client()

    def statuses(self, keys: list[str]) -> dict[str, dict]:
        """{key: {status, category (new | indeterminate | done), assignee, summary, updated}} for the given tickets.
        Keys that do not look like Jira keys are skipped; tickets Jira does not return are left out."""
        keys = [k for k in dict.fromkeys(keys) if KEY.match(k)][:100]
        if not keys or not configured():
            return {}
        r = self.http.get(f"{self.base}/rest/api/3/search/jql", auth=self.auth, timeout=30,
                          headers={"Accept": "application/json"},
                          params={"jql": f"key in ({','.join(keys)})", "fields": "status,assignee,summary,updated",
                                  "maxResults": len(keys)})
        r.raise_for_status()
        out = {}
        for i in r.json().get("issues", []):
            f = i.get("fields") or {}
            st = f.get("status") or {}
            out[i["key"]] = {"status": st.get("name", ""), "category": (st.get("statusCategory") or {}).get("key", ""),
                             "assignee": (f.get("assignee") or {}).get("displayName", ""),
                             "summary": f.get("summary", ""), "updated": f.get("updated", "")}
        return out
