"""A token per agent, with scopes (delivery plan A6). Replaces the one shared POA_AGENT_TOKEN.

Why: with one shared token every agent can do everything (post any task's result, decide gates), a leak means
rotating every agent at once, and POA cannot tell which agent called. A named token fixes all three: the hub's caller
statistics, run events and logs show the real agent, and one agent's token is revoked without touching the others.

Scopes
  hub            call the shared sub-agents (/api/hub/*, /mcp)
  handoff:read   read handoffs (/api/runs/{id}/handoff/*)
  result:write   post a task result (C6) to /api/runs/{id}/tasks/{key}/result
  scm:events     post pull-request / review / CI events (/api/integrations/scm/*)
  jira:events    post Jira webhooks (/api/integrations/jira/*)
  gates          send Flight Control gate events (C7, /api/integrations/flight-control/*)
  *              all of the above (for a trusted orchestrator only)

Where tokens come from (first match wins)
  1. the database: `poa agent-token issue NAME --scopes ...` or POST /api/agent-tokens (logged-in user); only the
     sha256 is stored, the token is shown once;
  2. POA_AGENT_TOKENS (JSON): {"build-agent": {"sha256": "<hex>", "scopes": ["result:write"]}} - "token" instead of
     "sha256" also works but keeps a secret in the environment in clear;
  3. the legacy shared POA_AGENT_TOKEN (all scopes, caller unknown) until POA_AGENT_TOKEN_RETIRED=1.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
from dataclasses import dataclass, field

SCOPES = {
    "hub": "call the shared sub-agents (REST and MCP)",
    "handoff:read": "read handoffs: envelope, architecture brief, Jira specs, context packs, readback",
    "result:write": "post task results (C6)",
    "scm:events": "post pull-request, review and CI events",
    "jira:events": "post Jira webhooks",
    "gates": "send Flight Control gate events (C7)",
    "flow": "team pipeline messages (poa.msg/v1): hand-offs, results, questions, status, errors",
}
NAME = re.compile(r"^[a-z0-9][a-z0-9._-]{1,59}$")
CACHE_SECONDS = 30.0


@dataclass(frozen=True)
class Principal:
    name: str
    scopes: frozenset[str] = field(default_factory=frozenset)
    source: str = "db"                        # db | env | legacy

    def can(self, scope: str) -> bool:
        return "*" in self.scopes or scope in self.scopes

    @property
    def caller(self) -> str:
        return f"agent:{self.name}"


def sha(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def required_scope(method: str, path: str) -> str | None:
    """Which scope an agent needs for this request (None: not an agent endpoint)."""
    if path.startswith("/api/hub") or path == "/mcp":
        return "hub"
    if path.startswith("/api/runs/") and "/handoff" in path and method == "GET":
        return "handoff:read"
    if path.startswith("/api/runs/") and path.endswith("/result") and "/tasks/" in path and method == "POST":
        return "result:write"
    if path.startswith("/api/integrations/scm/"):
        return "scm:events"
    if path.startswith("/api/integrations/jira/webhook"):
        return "jira:events"
    if path.startswith("/api/integrations/flight-control/gates"):
        return "gates"
    if path.startswith("/api/flow/messages"):
        return "flow"
    return None


class AgentAuth:
    def __init__(self, store):
        self.store = store
        self._cache: dict[str, tuple[float, Principal | None]] = {}
        self._used: dict[str, float] = {}
        self._lock = threading.Lock()
        self.legacy_uses = 0

    # ------------------------------------------------------------------ configuration
    @staticmethod
    def _env_tokens() -> dict[str, Principal]:
        raw = os.environ.get("POA_AGENT_TOKENS", "").strip()
        if not raw:
            return {}
        try:
            data = json.loads(raw)
        except ValueError:
            return {}
        out: dict[str, Principal] = {}
        for name, spec in (data.items() if isinstance(data, dict) else []):
            if not isinstance(spec, dict):
                continue
            digest = spec.get("sha256") or (sha(spec["token"]) if spec.get("token") else "")
            scopes = spec.get("scopes") or []
            if digest and NAME.match(str(name)):
                out[digest.lower()] = Principal(str(name), frozenset(map(str, scopes)), "env")
        return out

    @staticmethod
    def legacy_token() -> str:
        if os.environ.get("POA_AGENT_TOKEN_RETIRED") == "1":
            return ""
        return os.environ.get("POA_AGENT_TOKEN", "")

    def configured(self) -> bool:
        """True when any agent token exists. While none does, a local (non-public) POA accepts agent callbacks
        without a token, as before."""
        if self.legacy_token() or self._env_tokens():
            return True
        hit = self._cache.get("__any__")
        if hit and hit[0] > time.monotonic():
            return hit[1] is not None
        live = any(not t["revoked_at"] for t in self.store.token_list())
        self._cache["__any__"] = (time.monotonic() + CACHE_SECONDS, Principal("any") if live else None)
        return live

    # ------------------------------------------------------------------ authentication
    def authenticate(self, authorization: str | None) -> Principal | None:
        if not authorization or not authorization.startswith("Bearer "):
            return None
        token = authorization[7:].strip()
        if not token:
            return None
        digest = sha(token)
        hit = self._cache.get(digest)
        if hit and hit[0] > time.monotonic():
            principal = hit[1]
        else:
            principal = self._lookup(token, digest)
            self._cache[digest] = (time.monotonic() + CACHE_SECONDS, principal)
        if principal is None:
            return None
        if principal.source == "legacy":
            self.legacy_uses += 1
        elif principal.source == "db":
            last = self._used.get(principal.name, 0.0)
            if time.monotonic() - last > 60:            # at most one write per agent per minute
                self._used[principal.name] = time.monotonic()
                try:
                    self.store.token_used(principal.name)
                except Exception:
                    pass
        return principal

    def _lookup(self, token: str, digest: str) -> Principal | None:
        row = self.store.token_by_hash(digest)
        if row:
            return Principal(row["name"], frozenset(s for s in row["scopes"].split(",") if s), "db")
        env = self._env_tokens().get(digest)
        if env:
            return env
        legacy = self.legacy_token()
        if legacy and hmac.compare_digest(token, legacy):
            return Principal("shared", frozenset({"*"}), "legacy")
        return None

    def forget(self) -> None:
        with self._lock:
            self._cache.clear()

    # ------------------------------------------------------------------ management
    def issue(self, name: str, scopes: list[str], note: str = "", by: str = "") -> str:
        name = name.strip().lower()
        if not NAME.match(name) or name == "shared":
            raise ValueError("agent name: 2-60 characters, lowercase letters, digits, '.', '_' or '-' ('shared' is "
                             "reserved for the legacy token)")
        bad = [s for s in scopes if s != "*" and s not in SCOPES]
        if bad or not scopes:
            raise ValueError(f"unknown or missing scopes {bad}; choose from {sorted(SCOPES)} or '*'")
        token = "poa_" + secrets.token_urlsafe(32)
        self.store.token_put(name, sha(token), ",".join(sorted(set(scopes))), note, by)
        self.forget()
        return token

    def revoke(self, name: str) -> bool:
        ok = self.store.token_revoke(name.strip().lower())
        self.forget()
        return ok

    def describe(self) -> dict:
        env = self._env_tokens()
        return {"scopes": SCOPES,
                "tokens": self.store.token_list(),
                "environment_tokens": sorted({p.name for p in env.values()}),
                "shared_token": {"configured": bool(os.environ.get("POA_AGENT_TOKEN")),
                                 "retired": os.environ.get("POA_AGENT_TOKEN_RETIRED") == "1",
                                 "uses_since_start": self.legacy_uses,
                                 "advice": "give every agent its own token, then set POA_AGENT_TOKEN_RETIRED=1"}}
