"""Sending a poa.msg/v1 message to a team agent.

An agent acknowledges with HTTP 2xx. It may answer at once in the response body: one envelope, a list of them, or
{"messages": [...]}. Anything else in the body is ignored. Tests and local runs replace the transport with a function.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import httpx

from ..integrations.correlation import Correlation


@dataclass
class Delivery:
    ok: bool                                  # acknowledged
    replies: list[dict] = field(default_factory=list)
    error: str = ""
    status: int = 0
    temporary: bool = True                    # worth retrying


def http_send(agent, wire: dict) -> Delivery:
    headers = {"Content-Type": "application/json",
               **Correlation(wire.get("request_id", ""), wire.get("task_key", ""), "", wire.get("idempotency_key", "")).headers()}
    if agent.token:
        headers["Authorization"] = f"Bearer {agent.token}"
    try:
        r = httpx.post(agent.url, json=wire, headers=headers, timeout=agent.timeout_s)
    except httpx.HTTPError as e:
        return Delivery(False, error=f"{type(e).__name__}: {e}"[:300], temporary=True)
    if r.status_code >= 400:
        return Delivery(False, error=f"HTTP {r.status_code}: {r.text[:200]}", status=r.status_code,
                        temporary=r.status_code >= 500 or r.status_code in (408, 429))
    replies: list[dict] = []
    try:
        body = r.json()
        if isinstance(body, dict) and isinstance(body.get("messages"), list):
            replies = [m for m in body["messages"] if isinstance(m, dict)]
        elif isinstance(body, dict) and body.get("type"):
            replies = [body]
        elif isinstance(body, list):
            replies = [m for m in body if isinstance(m, dict)]
    except ValueError:
        pass
    return Delivery(True, replies, status=r.status_code)
