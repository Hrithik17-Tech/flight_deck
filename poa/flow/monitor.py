"""Flow monitor sub-agent: watches every hop of the team pipeline and raises incidents.

It sees a copy of every message (POA's own and the other agents'), and checks:
  * order        each stage reported by the agent that owns it, forwards; a step back or a skipped stage is noted
  * timers       how long the memory agent, a person, or the agent that owns the next stage has been silent
  * rework       how many times testing has sent a task back to coding (more than POA_MAX_REWORK: a person decides)
  * deadlock     agents that report they are waiting on each other in a circle
  * delivery     messages that could not be delivered (raised by the outbox)
Every incident is logged on the request and handed to the resolver at once.
"""
from __future__ import annotations

import os

from .envelope import REWORK, STAGE_OWNER, STAGES, stage_index


class Monitor:
    def __init__(self, engine):
        self.e = engine

    @property
    def store(self):
        return self.e.store

    def raise_(self, rid: str, kind: str, severity: str, detail: str, agent: str = "", task_key: str = "",
               dedupe: str = "", data: dict | None = None) -> str | None:
        iid = self.store.incident_open({"run_id": rid, "kind": kind, "severity": severity, "agent": agent,
                                        "task_key": task_key, "detail": detail[:2000], "data": data or {},
                                        "dedupe": (dedupe or f"{rid}:{kind}:{agent}:{task_key}")[:160]})
        if iid:
            self.e.event(rid, f"{iid} {kind} ({severity}): {detail}", "flow-monitor", {"incident": iid})
            if severity != "info":
                self.e.resolver.handle(iid)
        return iid

    # ------------------------------------------------------------------ stage events from the agents
    def stage_event(self, rid: str, msg) -> None:
        s = self.e._settings(rid)
        stage = msg.stage
        if stage == REWORK:
            rework = s.get("rework") or {}
            n = rework.get(msg.task_key or "_", 0) + 1
            rework[msg.task_key or "_"] = n
            self.e._settings(rid, rework=rework)
            limit = int(os.environ.get("POA_MAX_REWORK", "2"))
            self.e.event(rid, f"{msg.task_key or 'work'} sent back by {msg.sender} (rework {n} of {limit})", "flow-monitor")
            if n > limit:
                self.raise_(rid, "LOOP", "error", f"{msg.task_key} has been sent back {n} times", agent="coding",
                            task_key=msg.task_key, dedupe=f"{rid}:loop:{msg.task_key}")
            return
        if stage not in STAGES:
            self.e.event(rid, f"{msg.sender} reported stage {stage}", "flow-monitor")
            return
        cur = s.get("pipeline_stage") or "PLANNED"
        ci, ni = stage_index(cur), stage_index(stage)
        owner = STAGE_OWNER.get(stage)
        if owner and msg.sender not in (owner, "poa"):            # POA records a manager's approval itself
            self.raise_(rid, "WRONG_SENDER", "warning", f"{stage} reported by {msg.sender}, expected {owner}",
                        agent=msg.sender, dedupe=f"{rid}:wrong:{stage}:{msg.sender}")
        if ni < ci:
            self.raise_(rid, "OUT_OF_ORDER", "warning", f"{msg.sender} reported {stage} after {cur}",
                        agent=msg.sender, dedupe=f"{rid}:back:{stage}")
            return
        if ni > ci + 1:
            self.raise_(rid, "SKIPPED", "warning", f"stage(s) {', '.join(STAGES[ci + 1:ni])} not reported before {stage}",
                        agent=msg.sender, dedupe=f"{rid}:skip:{stage}")
        times = s.get("stage_times") or {}
        times[stage] = self.e.clock()
        self.e._settings(rid, pipeline_stage=stage, stage_times=times)
        self.e.event(rid, f"stage {stage} reported by {msg.sender}", msg.sender)
        for inc in self.store.incidents_list(rid, "open"):
            if inc["kind"] == "STALLED":
                self.store.incident_update(inc["id"], status="resolved", action=f"moved on: {stage}")
        if stage == "TDRF_CREATED":
            self.e.start_architecture(rid, why="the TDRF record exists")
        if stage == "DELIVERED":
            self.store.locks_release(rid)
            self.store.set_run_status(rid, "COMPLETED", actor=msg.sender, reason="delivered to the requester by the handoff agent")
            self.e.free_code_waits()                             # requests waiting on this one take the code now

    # ------------------------------------------------------------------ periodic checks
    def check_all(self) -> int:
        n = 0
        waits: dict[str, set[str]] = {}
        for r in self.store.runs():
            if r["status"] not in ("AWAITING_REQUESTER", "AWAITING_MEMORY", "HANDED_OFF"):
                continue
            s = self.e.p.settings(r["id"])
            if s.get("flow") != "team":
                continue
            n += self.check(r["id"], r["status"], s)
            for agent, st in (s.get("agent_status") or {}).items():
                w = st.get("waiting_on") if isinstance(st, dict) else None
                if isinstance(w, str) and w:
                    waits.setdefault(agent, set()).add(w)
                elif isinstance(w, dict) and w.get("agent"):
                    waits.setdefault(agent, set()).add(str(w["agent"]))
        cycle = find_cycle(waits)
        if cycle:
            rid = next((r["id"] for r in self.store.runs() if r["status"] == "HANDED_OFF"), "")
            if rid and self.raise_(rid, "DEADLOCK", "error", "agents are waiting on each other: " + " -> ".join(cycle),
                                   dedupe="deadlock:" + ">".join(sorted(cycle))):
                n += 1
        return n

    def check(self, rid: str, status: str, s: dict) -> int:
        now, n = self.e.clock(), 0
        if status == "AWAITING_MEMORY":
            req = s.get("memory_request") or {}
            limit = self.e.agents["memory"].stage_minutes * 60
            if req and now - req.get("sent_at", now) > limit:
                n += bool(self.raise_(rid, "TIMEOUT", "error", f"no answer from the memory agent after {limit / 60:.0f} min",
                                      agent="memory", dedupe=f"{rid}:memtimeout:{req.get('attempt', 1)}",
                                      data={"attempt": req.get("attempt", 1)}))
        elif status == "AWAITING_REQUESTER":
            a = self.e.open_ask(rid)
            if a:
                n += self._remind(rid, a, now)
        elif status == "HANDED_OFF" and self.e.open_ask(rid, blocking_only=False):
            n += self._remind(rid, self.e.open_ask(rid, blocking_only=False), now)   # waiting on a person, not stalled
        elif status == "HANDED_OFF":
            cur = s.get("pipeline_stage") or "PLANNED"
            i = stage_index(cur)
            if 0 <= i < len(STAGES) - 1:
                nxt = STAGES[i + 1]
                owner = STAGE_OWNER.get(nxt, "")
                since = (s.get("stage_times") or {}).get(cur, now)
                limit = self.e.agents[owner].stage_minutes * 60 if owner in self.e.agents else 3600
                if now - since > limit:
                    n += bool(self.raise_(rid, "STALLED", "warning", f"nothing from {owner or 'the next agent'} for "
                                          f"{(now - since) / 60:.0f} min after {cur} (expected {nxt})", agent=owner,
                                          dedupe=f"{rid}:stalled:{cur}", data={"stage": cur, "expected": nxt}))
        return n


def _remind_impl(mon, rid: str, a: dict, now: float) -> int:
    """A question waiting for a person: a reminder after POA_REMIND_HOURS, an incident after POA_ESCALATE_HOURS."""
    age_h = (now - a["created_at"]) / 3600
    remind, escalate = float(os.environ.get("POA_REMIND_HOURS", "24")), float(os.environ.get("POA_ESCALATE_HOURS", "72"))
    who = (a.get("meta") or {}).get("for") or "requester"
    if age_h >= escalate and a["reminders"] < 2:
        a["reminders"] = 2
        mon.store.put(rid, f"ask:{a['id']}", a)
        return int(bool(mon.raise_(rid, "HUMAN_WAIT", "warning", f"{a['id']} unanswered for {age_h:.0f} h ({who})",
                                   dedupe=f"{rid}:humanwait:{a['id']}", data={"ask": a["id"]})))
    if age_h >= remind and a["reminders"] < 1:
        a["reminders"] = 1
        mon.store.put(rid, f"ask:{a['id']}", a)
        mon.e.alert(rid, f"reminder: {a['question'][:300]}", who)
    return 0


Monitor._remind = _remind_impl


def find_cycle(graph: dict[str, set[str]]) -> list[str] | None:
    """A circle in 'who waits on whom', as a list that starts and ends with the same agent."""
    state: dict[str, int] = {}
    stack: list[str] = []

    def visit(v: str) -> list[str] | None:
        state[v] = 1
        stack.append(v)
        for w in sorted(graph.get(v, ())):
            if state.get(w) == 1:
                return stack[stack.index(w):] + [w]
            if not state.get(w):
                found = visit(w)
                if found:
                    return found
        state[v] = 2
        stack.pop()
        return None

    for v in sorted(graph):
        if not state.get(v):
            found = visit(v)
            if found:
                return found
    return None
