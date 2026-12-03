"""poa.msg/v1: the message every agent in the team pipeline sends and receives.

{
  "schema": "poa.msg/v1", "message_id": "MSG-8f21a0c3",
  "request_id": "RUN-AB12CD", "tdrf_id": "TDRF-00312", "task_key": "LP-43",
  "from": "git", "to": "coding", "type": "handoff", "stage": "BRANCHED",
  "seq": 14, "idempotency_key": "b6e1...", "reply_to": "MSG-8e90",
  "sent_at": "2026-12-03T22:14:05+05:30", "payload": {...}
}

Rules
  * every message names the request; a message about one task names the task;
  * a receiver acknowledges with HTTP 2xx (or an `ack` message); no acknowledgement means the sender retries with the
    SAME idempotency key, and the receiver drops the repeat;
  * every agent sends POA a copy of each message it sends to another agent (POST /api/flow/messages), so the flow
    monitor sees the whole pipeline;
  * `seq` increases per sender and request, so out-of-order delivery can be detected.
"""
from __future__ import annotations

import hashlib
import secrets
from datetime import datetime, timezone
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

SCHEMA = "poa.msg/v1"
TYPES = ("handoff", "ack", "status", "result", "question", "answer", "command", "error")
COMMANDS = ("status", "pause", "resume", "retry", "cancel", "change")
# Pipeline stages in order; the agent expected to report each one.
STAGES = ["RECEIVED", "UNDERSTOOD", "SCOPE_CONFIRMED", "PROJECT_CONFIRMED", "MEMORY_CHECKED", "PLANNED",
          "TDRF_CREATED", "ARCH_DRAFTED", "ARCH_APPROVED", "JIRA_CREATED", "BRANCHED", "CODED", "TESTED", "DELIVERED"]
STAGE_OWNER = {"MEMORY_CHECKED": "memory", "TDRF_CREATED": "tdrf", "ARCH_DRAFTED": "architecture",
               "ARCH_APPROVED": "architecture", "JIRA_CREATED": "jira", "BRANCHED": "git", "CODED": "coding",
               "TESTED": "testing", "DELIVERED": "handoff"}
REWORK = "REWORK"            # testing sends work back to coding


class Msg(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")
    schema_: str = Field(SCHEMA, alias="schema")
    message_id: str = ""
    request_id: str
    tdrf_id: str = ""
    task_key: str = ""
    sender: str = Field(alias="from")
    receiver: str = Field(alias="to")
    type: Literal["handoff", "ack", "status", "result", "question", "answer", "command", "error"]
    stage: str = ""
    seq: int = 0
    idempotency_key: str = ""
    reply_to: str = ""
    sent_at: str = ""
    payload: dict[str, Any] = {}

    def wire(self) -> dict:
        return self.model_dump(by_alias=True)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def new_id() -> str:
    return "MSG-" + secrets.token_hex(4)


def key_for(*parts: object) -> str:
    return hashlib.sha256("\x1f".join(map(str, parts)).encode()).hexdigest()[:32]


def stage_index(stage: str) -> int:
    return STAGES.index(stage) if stage in STAGES else -1
