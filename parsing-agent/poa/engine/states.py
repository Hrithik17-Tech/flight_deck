"""Task state machine (MP §10). The backend owns transitions: anything not in this table is illegal,
whoever asks for it (system, agent, LLM recommendation or user)."""
from __future__ import annotations

from ..contracts import TaskState as S

TRANSITIONS: dict[S, set[S]] = {
    S.CREATED: {S.PLANNED, S.CANCELLED},
    S.PLANNED: {S.AWAITING_APPROVAL, S.READY, S.BLOCKED, S.SUPERSEDED, S.CANCELLED},
    S.AWAITING_APPROVAL: {S.APPROVED, S.REJECTED, S.SUPERSEDED, S.CANCELLED},
    S.APPROVED: {S.READY, S.BLOCKED, S.SUPERSEDED, S.CANCELLED},
    S.READY: {S.DISPATCHED, S.BLOCKED, S.SUPERSEDED, S.CANCELLED},
    S.DISPATCHED: {S.RUNNING, S.FAILED, S.CANCELLED},
    S.RUNNING: {S.COMPLETED, S.FAILED, S.BLOCKED, S.CANCELLED},
    S.COMPLETED: {S.VERIFICATION_PENDING},
    S.VERIFICATION_PENDING: {S.VERIFIED, S.FAILED, S.RETRYING, S.CANCELLED},   # RETRYING: requested design iteration; CANCELLED: human rejects
    S.FAILED: {S.RETRYING, S.BLOCKED, S.CANCELLED, S.SUPERSEDED},
    S.RETRYING: {S.DISPATCHED, S.CANCELLED},
    S.BLOCKED: {S.READY, S.AWAITING_APPROVAL, S.CANCELLED, S.SUPERSEDED},
    S.VERIFIED: {S.SUPERSEDED, S.RETRYING},   # RETRYING: an approved design reopened because implementation cannot follow it          # a requirement change can invalidate verified work (MP §17)
    S.REJECTED: {S.SUPERSEDED},
    S.CANCELLED: set(),
    S.SUPERSEDED: set(),
}

TERMINAL = {S.VERIFIED, S.REJECTED, S.CANCELLED, S.SUPERSEDED}


class IllegalTransition(Exception):
    def __init__(self, frm: S, to: S):
        super().__init__(f"illegal task transition {frm.value} -> {to.value}")
        self.frm, self.to = frm, to


def check_transition(frm: S, to: S) -> None:
    if to not in TRANSITIONS[frm]:
        raise IllegalTransition(frm, to)
