"""Flight Control gate adapter (delivery plan A5, contract C7).

Gate event (both directions), schema poa.gate_event/v1:

  {"schema": "poa.gate_event/v1", "event_id": "...", "gate_id": "POA-B", "request_id": "RUN-AB12CD",
   "status": "WAITING" | "PASSED" | "NOT_REACHED" | "FAILED",          # POA -> Flight Control
   "decision": "APPROVED" | "REJECTED" | "ANSWERED" | "WAIT",           # Flight Control -> POA
   "decided_by": "priya@company.com", "decided_at": "2026-12-01T10:00:00+00:00", "reason": "...",
   "answers": "...",                      # POA-A only: the answers to the open questions
   "task_token": "...",                   # Step Functions waitForTaskToken token (decision WAIT)
   "links": {...}, "correlation": {...}}

POA -> Flight Control (a reconciliation, safe to repeat): whenever one of POA's gates changes status, POA POSTs the
event to POA_FLIGHT_CONTROL_URL (Bearer POA_FLIGHT_CONTROL_TOKEN). A gate whose status was already delivered is not
sent again; a failed delivery is retried by the next sync.

Step Functions: Flight Control can pause its state machine on a POA gate with `.waitForTaskToken` and hand POA the
token (decision WAIT). When the gate passes POA calls SendTaskSuccess with the envelope summary; when the run is
cancelled, SendTaskFailure. The call goes through boto3 (region POA_SFN_REGION / AWS_REGION) when it is installed,
otherwise to POA_FLIGHT_CONTROL_URL + "/task-callback".

Flight Control -> POA (POST /api/integrations/flight-control/gates, token scope `gates`):
  POA-INTAKE  APPROVED -> continue despite a failed parse check (reason required)
  POA-A       ANSWERED -> the answers start re-analysis;  APPROVED -> proceed on documented assumptions (reason)
  POA-B       APPROVED -> plan approved;  REJECTED -> plan rejected with the reason as feedback
Decisions are people's: `decided_by` must name a person. A decision on a gate POA does not own (one of the
pipeline's other gates) is recorded on the run for traceability and changes nothing.
"""
from __future__ import annotations

import os
from datetime import datetime, timezone

import httpx

from . import correlation as c1

POA_GATES = {"POA-INTAKE", "POA-A", "POA-B"}
SCHEMA = "poa.gate_event/v1"


class GateError(Exception):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _sfn_send(token: str, ok: bool, output: dict) -> None:
    import json
    try:
        import boto3  # type: ignore
    except ImportError:
        url = os.environ.get("POA_FLIGHT_CONTROL_URL", "")
        if not url:
            raise GateError("no boto3 and no POA_FLIGHT_CONTROL_URL to return the Step Functions token")
        r = httpx.post(url.rstrip("/") + "/task-callback", json={"task_token": token, "success": ok, "output": output},
                       headers=_headers(), timeout=20)
        if r.status_code >= 400:
            raise GateError(f"Flight Control task-callback -> {r.status_code}")
        return
    sfn = boto3.client("stepfunctions", region_name=os.environ.get("POA_SFN_REGION") or os.environ.get("AWS_REGION"))
    if ok:
        sfn.send_task_success(taskToken=token, output=json.dumps(output))
    else:
        sfn.send_task_failure(taskToken=token, error="POA.RunCancelled", cause=json.dumps(output)[:32000])


def _headers() -> dict:
    h = {"Content-Type": "application/json", **c1.current().headers()}
    if os.environ.get("POA_FLIGHT_CONTROL_TOKEN"):
        h["Authorization"] = f"Bearer {os.environ['POA_FLIGHT_CONTROL_TOKEN']}"
    return h


def _post(event: dict) -> None:
    url = os.environ.get("POA_FLIGHT_CONTROL_URL", "")
    r = httpx.post(url, json=event, headers=_headers() | {c1.H_IDEMPOTENCY: event["event_id"]}, timeout=20)
    if r.status_code >= 400:
        raise GateError(f"Flight Control answered {r.status_code}: {r.text[:200]}")


class FlightControl:
    ACTOR = "flight-control"

    def __init__(self, p, send=None, task_callback=None):
        self.p = p
        self.send = send or (_post if os.environ.get("POA_FLIGHT_CONTROL_URL") else None)
        self.task_callback = task_callback or _sfn_send

    def ledger(self, rid: str) -> dict:
        return self.p._latest_dict(rid, "gates:flight-control") or {"sent": {}, "tokens": {}, "returned": {}}

    def _save(self, rid: str, led: dict) -> None:
        self.p.store.put(rid, "gates:flight-control", led)

    def gates(self, rid: str) -> list[dict]:
        from ..skills.handoffs import envelope
        env = envelope(self.p, rid)
        return [{**g, "status": "FAILED" if env["status"] == "CANCELLED" and g["status"] != "PASSED" else g["status"]}
                for g in env["gates"]]

    def event(self, rid: str, gate: dict) -> dict:
        base = f"/api/runs/{rid}"
        dec = self._last_decision(rid, gate["id"]) if gate["status"] == "PASSED" else {}
        return {"schema": SCHEMA, "event_id": c1.idempotency_key(rid, gate["id"], gate["status"]),
                "gate_id": gate["id"], "gate_name": gate["name"], "request_id": rid, "status": gate["status"],
                "decided_by": dec.get("actor", ""), "decided_at": dec.get("created_at", ""), "reason": dec.get("reason", ""),
                "at": _now(), "links": {"envelope": f"{base}/handoff", "run": f"/#/runs/{rid}"},
                "correlation": c1.Correlation(rid).as_dict()}

    def _last_decision(self, rid: str, gate_id: str) -> dict:
        subject = {"POA-INTAKE": "intake", "POA-A": "requirements@", "POA-B": "plan@"}[gate_id]
        from ..contracts import Decision
        rows = [d for d in self.p.store.get_all(rid, "decision", Decision) if d.subject.startswith(subject)]
        return rows[-1].model_dump(mode="json") if rows else {}

    def push(self, rid: str) -> dict:
        """Send every gate whose status changed since the last delivery; return Step Functions tokens."""
        led = self.ledger(rid)
        out: dict[str, str] = {}
        dirty = False
        with c1.bound(c1.Correlation(rid)):
            for g in self.gates(rid):
                if self.send and led["sent"].get(g["id"]) != g["status"] and g["status"] != "NOT_REACHED":
                    self.send(self.event(rid, g))
                    led["sent"][g["id"]] = g["status"]
                    out[g["id"]] = f"sent {g['status']}"
                    dirty = True
                token = led["tokens"].get(g["id"])
                if token and g["status"] in ("PASSED", "FAILED") and led["returned"].get(g["id"]) != token:
                    self.task_callback(token, g["status"] == "PASSED", self.event(rid, g))
                    led["returned"][g["id"]] = token
                    out[g["id"]] = (out.get(g["id"], "") + f" token returned ({g['status']})").strip()
                    dirty = True
        if dirty:
            self._save(rid, led)
        return out

    # ------------------------------------------------------------------ inbound
    def receive(self, ev: dict, agent: str) -> dict:
        gate, rid = str(ev.get("gate_id", "")).upper(), str(ev.get("request_id", "")).upper()
        decision = str(ev.get("decision", "")).upper()
        who = str(ev.get("decided_by", "")).strip()[:80]
        reason = str(ev.get("reason", "")).strip()
        if not rid or not gate or not decision:
            raise GateError("gate_id, request_id and decision are required")
        self.p.store.run(rid)                                   # 404 for an unknown run
        with c1.bound(c1.Correlation(rid, idempotency_key=str(ev.get("event_id", "")))):
            if decision == "WAIT":
                token = str(ev.get("task_token", ""))
                if not token or gate not in POA_GATES:
                    raise GateError("WAIT needs a task_token and one of POA's gates " + ", ".join(sorted(POA_GATES)))
                led = self.ledger(rid)
                led["tokens"][gate] = token
                self._save(rid, led)
                self.p.store.log_event(rid, f"gate:{gate}", agent, "Flight Control waits for this gate (task token stored)")
                return {"applied": True, "detail": "token stored; returned when the gate passes", "push": self.push(rid)}
            if not who or who.lower().startswith(("agent", "poa", "system")):
                raise GateError("decided_by must name the person who decided; agents do not decide gates")
            actor = f"{who} via flight-control"
            if gate not in POA_GATES:
                self.p.store.log_event(rid, f"gate:{gate}", actor, f"{decision}: {reason}"[:1000],
                                       {"event": {k: ev.get(k) for k in ("gate_id", "decision", "decided_at", "event_id")}})
                return {"applied": False, "detail": f"{gate} is not a POA gate; recorded on the run"}
            status = self.p.store.run(rid)["status"]
            done = self._apply(rid, gate, decision, actor, reason, str(ev.get("answers", "")), status)
        return {"applied": True, "detail": done}

    def _apply(self, rid, gate, decision, actor, reason, answers, status) -> str:
        p = self.p
        expected = {"POA-INTAKE": {"INTAKE_REVIEW"}, "POA-A": {"AWAITING_CLARIFICATION"},
                    "POA-B": {"AWAITING_PLAN_APPROVAL", "PLAN_INVALID"}}[gate]
        if status not in expected:
            raise GateError(f"{rid} is {status}; {gate} is not waiting for a decision")
        if gate == "POA-INTAKE" and decision == "APPROVED":
            p.accept_intake(rid, actor, reason)
            return "parse check accepted; analysis continues"
        if gate == "POA-A" and decision == "ANSWERED":
            if not answers.strip():
                raise GateError("ANSWERED needs the answers")
            p.clarify(rid, answers, actor)
            return "answers recorded; re-analysis starts"
        if gate == "POA-A" and decision == "APPROVED":
            p.accept_requirements(rid, actor, reason)
            return "requirements accepted on documented assumptions"
        if gate == "POA-B" and decision == "APPROVED":
            p.approve_plan(rid, actor, reason or "approved in Flight Control")
            return "plan approved"
        if gate == "POA-B" and decision == "REJECTED":
            if not reason:
                raise GateError("a rejection needs the reason (it becomes the planner's feedback)")
            p.reject_plan(rid, actor, reason)
            return "plan rejected; re-planning with the feedback"
        raise GateError(f"{decision} is not a valid decision for {gate}")
