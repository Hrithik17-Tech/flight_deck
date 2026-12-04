"""The Jira agent (Dhruv Patel) through its own REST API (JIRA-agent-API.md, 4 Dec 2026).

The Jira agent turns an approved architecture into Jira tickets and asks a PERSON "create it? (yes/no)" before every
ticket; that confirmation is enforced in its code and POA must never automate it. So POA:

  handoff ARCH_APPROVED   POST /api/sessions {architecture_session, project_key}: the agent fetches the hand-off from
                          the Architecture Agent itself. The same session + project again returns the same chat, so a
                          retry never creates duplicate tickets. Without an architecture session, POA sends `message`.
  each agent question     becomes a question in POA for the project's product owner (else the requester); the person's
                          own words are sent back with POST /api/sessions/{id}/message
  answered elsewhere      someone answering in the Jira agent's own UI is picked up by polling GET /api/sessions/{id}
  finished                no open question left: the created tickets (from the agent's audit hook, `created`) are recorded
                          as JIRA_CREATED and handed to the Git agent

Auth: Bearer key from the variable named in token_env (JIRA_AGENT_API_KEY). Never logged.
"""
from __future__ import annotations

import re

import httpx

from .envelope import key_for, new_id, now_iso
from .transport import Delivery

PROTOCOL = "jira-api"
POLL_SECONDS = 60
TIMEOUT = 280
QUESTION = re.compile(r"\(yes\s*/\s*no\)|\byes\s*/\s*no\b|shall i create|should i create|create (it|this|them)\?|"
                      r"which (jira )?project|\?\s*$", re.I)


class JiraAgentAPI:
    def __init__(self, agent, http: httpx.Client | None = None):
        self.agent, self.base, self.http = agent, agent.url.rstrip("/"), http or httpx.Client()

    def _h(self) -> dict:
        h = {"Content-Type": "application/json", "Accept": "application/json"}
        if self.agent.token:
            h["Authorization"] = f"Bearer {self.agent.token}"
        return h

    def _call(self, method: str, path: str, body: dict | None = None) -> httpx.Response:
        return self.http.request(method, self.base + path, json=body, headers=self._h(), timeout=TIMEOUT)

    def send(self, wire: dict) -> Delivery:
        rid, t, p = wire.get("request_id", ""), wire.get("type"), wire.get("payload") or {}
        try:
            if t == "handoff" and wire.get("stage") == "ARCH_APPROVED":
                body: dict = {}
                if p.get("architecture_session"):
                    body["architecture_session"] = p["architecture_session"]
                else:
                    body["message"] = start_message(p)
                key = (p.get("project") or {}).get("jira_key")
                if key:
                    body["project_key"] = key
                r = self._call("POST", "/api/sessions", body)
            elif t == "answer" and p.get("chat_id"):
                r = self._call("POST", f"/api/sessions/{p['chat_id']}/message", {"text": p["text"]})
            elif t == "command" and p.get("chat_id"):
                r = self._call("GET", f"/api/sessions/{p['chat_id']}")
            else:
                return Delivery(True)
        except httpx.HTTPError as e:
            return Delivery(False, error=f"{type(e).__name__}: {e}"[:300], temporary=True)
        if r.status_code >= 400:
            return Delivery(False, error=f"HTTP {r.status_code}: {_detail(r)}", status=r.status_code,
                            temporary=r.status_code in (404, 408, 429, 500, 502, 503, 504) and t != "answer")
        return Delivery(True, [chat_message(rid, r.json(), self.agent, reply_to=wire.get("message_id", ""))], status=r.status_code)

    def poll(self, rid: str, chat_id: str) -> dict | None:
        r = self._call("GET", f"/api/sessions/{chat_id}")
        if r.status_code >= 400:
            return None
        return chat_message(rid, r.json(), self.agent)


def _detail(r: httpx.Response) -> str:
    try:
        d = r.json().get("detail", r.text)
        return str(d)[:400]
    except ValueError:
        return r.text[:300]


def start_message(p: dict) -> str:
    reqs = "\n".join(f"- {x.get('key')} {x.get('title')} ({x.get('priority')})" for x in p.get("requirements", []))
    arch = p.get("architecture") or {}
    comps = "\n".join(f"- {c.get('name')} ({c.get('status', '')})" for c in arch.get("components", []) if isinstance(c, dict))
    return (f"Create Jira tickets for {p.get('tdrf_id') or 'this request'}"
            f"{' in project ' + (p.get('project') or {}).get('project', '') if (p.get('project') or {}).get('project') else ''}.\n\n"
            f"Requirements:\n{reqs}\n\nComponents:\n{comps or '- (no architecture components given)'}")


def chat_message(rid: str, chat: dict, agent, reply_to: str = "") -> dict:
    transcript = chat.get("transcript") or []
    last = next((t.get("text", "") for t in reversed(transcript) if t.get("role") == "agent"), "")
    site = getattr(agent, "site", "") or ""
    created = [{"key": c.get("key"), "summary": c.get("summary", ""), "project": c.get("project", ""),
                "url": f"{site.rstrip('/')}/browse/{c.get('key')}" if site and c.get("key") else ""}
               for c in chat.get("created") or [] if isinstance(c, dict)]
    asking = bool(last) and bool(QUESTION.search(last[-600:]))
    return {"schema": "poa.msg/v1", "message_id": new_id(), "request_id": rid, "from": "jira", "to": "poa", "type": "status",
            "stage": "", "seq": 0, "reply_to": reply_to, "sent_at": now_iso(),
            "idempotency_key": key_for("jira-chat", chat.get("id"), chat.get("updated_at"), len(transcript)),
            "payload": {"chat_id": chat.get("id", ""), "title": chat.get("title", ""), "turns": len(transcript),
                        "updated_at": chat.get("updated_at", ""), "tickets": (chat.get("source") or {}).get("tickets"),
                        "created": created, "last_agent": last[-4000:], "asking": asking, "existing": bool(chat.get("existing")),
                        "state": "waiting for a person to confirm a ticket" if asking else "finished",
                        "message": f"{len(created)} ticket(s) created" + (" · waiting for a person's yes/no" if asking else "")}}
