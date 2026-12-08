"""Resolver sub-agent: decides what to do about each incident, and answers "where is my request?".

  TIMEOUT (memory agent)   ask again, up to POA_MEMORY_TRIES; then continue on POA's own scan (plan needs a person)
  DELIVERY_FAILED          the agent is unreachable after retries: tell its owner, try once more an hour later
  NOT_CONNECTED            nothing to do but wait: the message stays queued and goes out when the agent is connected
  AGENT_REJECTED           the agent refused POA's message (4xx): tell its owner, keep it for a person
  AGENT_ERROR              access problem: pause that task and ask the owner; temporary: tell the agent to retry;
                           anything else: a person decides
  STALLED                  ask the agent for its status and tell its owner
  LOOP                     too many rework loops: pause the task, a person decides
  HUMAN_WAIT               nobody answered: tell the product owner as well
  ASSIGNMENT / DEADLOCK    a person must decide; tell the team
  OUT_OF_ORDER, SKIPPED,   noted in the log; nothing to repair
  WRONG_SENDER
Incidents that need a person stay open until someone resolves them (POST /api/flow/incidents/{id}/resolve), which
also resumes a paused task.
"""
from __future__ import annotations

import os
import re

from . import config as cfg

ACCESS = re.compile(r"\b(401|403|forbidden|unauthori[sz]ed|permission|access denied|not allowed)\b", re.I)
TEMPORARY = re.compile(r"\b(5\d\d|timeout|timed out|temporar|unavailable|connection|rate limit|429)\b", re.I)
NOTE_ONLY = {"OUT_OF_ORDER", "SKIPPED", "WRONG_SENDER"}


class Resolver:
    def __init__(self, engine):
        self.e = engine

    @property
    def store(self):
        return self.e.store

    def handle_open(self) -> int:
        n = 0
        for inc in self.store.incidents_list(status="open"):
            if not inc["action"]:
                self.handle(inc["id"])
                n += 1
        return n

    def _inc(self, iid: str) -> dict | None:
        return next((i for i in self.store.incidents_list(status="open") if i["id"] == iid), None)

    def _owner(self, agent: str) -> str:
        a = self.e.agents.get(agent)
        return f"{a.name} owner{(' ' + a.owner) if a and a.owner else ''}" if a else "the team"

    def handle(self, iid: str) -> str:
        inc = self._inc(iid)
        if inc is None:
            return ""
        rid, kind, agent, task = inc["run_id"], inc["kind"], inc["agent"], inc["task_key"]
        resolve, action = False, ""
        if kind in NOTE_ONLY:
            action, resolve = "noted in the log; nothing to repair", True
        elif kind == "TIMEOUT" and agent == "memory":
            tries = int(os.environ.get("POA_MEMORY_TRIES", "2"))
            attempt = int(inc["data"].get("attempt", 1))
            if self.store.run(rid)["status"] != "AWAITING_MEMORY":
                action = "the memory agent answered in the meantime"
            elif attempt < tries:
                self._ask_memory_again(rid)
                action = f"asked the memory agent again (attempt {attempt + 1} of {tries})"
            else:
                self.e.memory_fallback(rid, f"the memory agent did not answer after {tries} attempts")
                self.e.alert(rid, "the memory agent did not answer; POA continued with its own code scan and the plan "
                                  "needs a person's approval", self._owner("memory"))
                action = "continued on POA's own code scan; plan approval by a person is required"
            resolve = True
        elif kind == "NOT_CONNECTED":
            action = "queued: it is sent as soon as the agent is connected"
        elif kind == "DELIVERY_FAILED":
            mid = inc["data"].get("message_id")
            if mid and not inc["data"].get("requeued"):
                self.store.msg_update(mid, status="pending", attempts=0, next_at=self.e.clock() + 3600)
                inc["data"]["requeued"] = True
                self.store.incident_update(iid, data=inc["data"])
            self.e.alert(rid, f"{agent} could not be reached: {inc['detail']}. POA tries once more in an hour.", self._owner(agent))
            action = "owner told; one more attempt in an hour"
        elif kind == "AGENT_REJECTED":
            self.e.alert(rid, f"{agent} refused POA's message: {inc['detail']}", self._owner(agent))
            action = "owner told; a person must check the message contract"
        elif kind == "AGENT_ERROR" and agent == "architecture" and inc["data"].get("code") == "run_failed":
            arch = self.e.p.settings(rid).get("arch") or {}
            if arch.get("attempts", 1) < int(os.environ.get("POA_ARCH_TRIES", "2")):
                self.e.start_architecture(rid, retry=True, why="the previous run failed")
                action, resolve = "sent the same request again (the Architecture Agent reuses or restarts the run)", True
            else:
                self.e.alert(rid, f"the architecture run failed again: {inc['detail']}", self._owner(agent))
                action = "failed twice: owner told; a person decides"
        elif kind == "AGENT_ERROR":
            text = f"{inc['data'].get('code', '')} {inc['detail']}"
            if ACCESS.search(text):
                self.e.command(rid, agent, "pause", task, "paused until access is fixed", "resolver")
                self.e.alert(rid, f"{agent} has an access problem ({inc['detail']}). {task or 'The task'} is paused; "
                                  "resolve the incident once access is granted and it resumes.", "DevOps and " + self._owner(agent))
                action = f"paused {task or 'the task'}; asked DevOps; resumes when resolved"
            elif TEMPORARY.search(text):
                self.e.command(rid, agent, "retry", task, "temporary error: please retry", "resolver")
                action, resolve = "told the agent to retry", True
            else:
                self.e.alert(rid, f"{agent} reported an error it could not recover from: {inc['detail']}", self._owner(agent))
                action = "a person decides; owner told"
        elif kind == "STALLED":
            if agent in self.e.agents:
                self.e.command(rid, agent, "status", task, "no update for a while", "resolver")
            self.e.alert(rid, inc["detail"], self._owner(agent))
            action = "asked the agent for its status; owner told"
        elif kind == "LOOP":
            self.e.command(rid, "coding", "pause", task, "too many rework loops: a person decides", "resolver")
            self.e.alert(rid, f"{task} keeps failing tests: a person needs to look before it continues", "the team lead")
            action = f"paused {task}; a person decides"
        elif kind == "HUMAN_WAIT":
            proj = cfg.projects().get(self.store.run(rid)["project_id"])
            who = proj.product_owner if proj and proj.product_owner else "the team lead"
            self.e.alert(rid, f"the requester has not answered: {inc['detail']}", who)
            action = f"escalated to {who}"
        else:                                                    # ASSIGNMENT, DEADLOCK, anything new
            self.e.alert(rid, f"{kind}: {inc['detail']}", "the team lead")
            action = "a person decides; team lead told"
        self.store.incident_update(iid, action=action, **({"status": "resolved"} if resolve else {}))
        self.e.event(rid, f"{iid} {kind}: {action}", "resolver")
        return action

    def _ask_memory_again(self, rid: str) -> None:
        self.store.set_run_status(rid, "PROJECT_CONFIRMED", reason="asking the memory agent again")
        self.e.memory(rid)

    def resolve(self, iid: str, actor: str, note: str = "") -> dict:
        inc = self._inc(iid)
        if inc is None:
            raise LookupError(f"no open incident {iid}")
        if inc["kind"] in ("AGENT_ERROR", "LOOP") and "paused" in inc["action"]:
            target = inc["agent"] if inc["kind"] == "AGENT_ERROR" else "coding"
            self.e.command(inc["run_id"], target, "resume", inc["task_key"], note or "fixed: please continue", actor)
        self.store.incident_update(iid, status="resolved", action=f"{inc['action']} · resolved by {actor}{': ' + note if note else ''}")
        self.e.event(inc["run_id"], f"{iid} resolved by {actor}{': ' + note if note else ''}", actor)
        return {"id": iid, "resolved": True}

    # ------------------------------------------------------------------ "where is my request?"
    def status_answer(self, rid: str) -> dict:
        from .envelope import STAGE_OWNER, STAGES, stage_index
        run, s = self.store.run(rid), self.e.p.settings(rid)
        stage = s.get("pipeline_stage")
        open_inc = self.store.incidents_list(rid, "open")
        ask = self.e.open_ask(rid, blocking_only=False)
        if run["status"] == "AWAITING_REQUESTER" and ask:
            line = f"Waiting for your answer: {ask['question']}"
        elif run["status"] == "AWAITING_MEMORY":
            line = "The memory agent is checking what already exists in the project."
        elif run["status"] == "HANDED_OFF" and stage:
            i = stage_index(stage)
            nxt = STAGES[i + 1] if 0 <= i < len(STAGES) - 1 else ""
            owner = self.e.agents.get(STAGE_OWNER.get(nxt, ""))
            line = f"Last step: {stage.replace('_', ' ').lower()}. Next: {nxt.replace('_', ' ').lower()}" + \
                (f" by the {owner.name}" if owner else "") + "."
        elif run["status"] == "COMPLETED":
            line = "Delivered."
        elif run["status"] == "CANCELLED":
            line = "Cancelled: nothing more will be done on this request."
        elif run["status"] == "FAILED":
            line = "Stopped by an error: a person needs to look at it."
        else:
            line = f"POA is working on it ({run['status'].replace('_', ' ').lower()})."
        if open_inc:
            line += f" {len(open_inc)} problem(s) being handled: " + "; ".join(f"{i['kind'].lower().replace('_', ' ')} ({i['action'] or 'new'})" for i in open_inc[:3])
        return {"request_id": rid, "tdrf_id": s.get("tdrf_id", ""), "status": run["status"], "stage": stage,
                "answer": line, "open_incidents": len(open_inc)}
