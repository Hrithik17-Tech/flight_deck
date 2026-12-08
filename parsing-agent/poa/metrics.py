"""Business metrics for the dashboard (MP §19, §21). Computed from stored records only."""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime

from .contracts import AgentResult, FailureRecord, RequirementSet, Verification
from .pipeline import Pipeline

HUMAN_STATUSES = {"INTAKE_REVIEW": "Parse verification failed — check the sources",
                  "AWAITING_CLARIFICATION": "Answer clarification questions",
                  "AWAITING_PLAN_APPROVAL": "Approve or reject the plan",
                  "PLAN_INVALID": "Plan failed validation — reject with feedback",
                  "NEEDS_ATTENTION": "Blocked tasks need a decision",
                  "AWAITING_REQUESTER": "The requester's choice is needed (scope, project or an existing feature)"}


def _latest(items, key):
    out = {}
    for i in items:
        out[key(i)] = i
    return list(out.values())


INACTIVE_TASK = {"SUPERSEDED", "CANCELLED", "REJECTED"}


def _open(f, run_status: str) -> bool:
    """A failure is open while its work can still run: not resolved, not closed, and not in a cancelled run."""
    return f.status not in ("RESOLVED", "CLOSED") and run_status != "CANCELLED"


def run_summary(p: Pipeline, rid: str) -> dict:
    run = p.store.run(rid)
    tasks = p.store.tasks(rid)
    usage = p.store.llm_usage(rid)
    reqs = p.store.get(rid, "requirements", RequirementSet)
    failures = p.failures(rid)
    states = Counter(t["state"] for t in tasks)
    return {**run, "requirements": len(reqs.analysis.requirements) if reqs else 0,
            "tasks": len(tasks), "task_states": dict(states), "verified": states.get("VERIFIED", 0),
            "active_tasks": sum(n for st, n in states.items() if st not in INACTIVE_TASK),
            "cost_usd": round(sum(u["cost_usd"] for u in usage), 6), "model_calls": len(usage),
            "failures": len(failures), "open_failures": sum(_open(f, run["status"]) for f in failures),
            "needs_human": HUMAN_STATUSES.get(run["status"], "")}


def overview(p: Pipeline) -> dict:
    runs = p.store.runs()
    summaries = [run_summary(p, r["id"]) for r in runs]
    tasks_all, verifs, results, failures, usage = [], [], [], [], []
    for r in runs:
        rid = r["id"]
        tasks_all += [{**t, "run_title": r["title"]} for t in p.store.tasks(rid)]
        for t in p.store.tasks(rid):
            verifs += [(rid, t["key"], v) for v in p.store.get_all(rid, f"verification:{t['key']}", Verification)]
            results += [(rid, t["key"], x) for x in p.store.get_all(rid, f"result:{t['key']}", AgentResult)]
        failures += [(f, r["status"]) for f in p.failures(rid)]
        usage += p.store.llm_usage(rid)

    verified = [t for t in tasks_all if t["state"] == "VERIFIED"]
    first_pass = [t for t in verified if t["attempts"] <= 1]
    res_by_exec = {(rid, k, x.execution_id): x for rid, k, x in results}
    caught = [(rid, k) for rid, k, v in verifs
              if v.status.value in ("FAILED_VERIFICATION", "PARTIALLY_VERIFIED")
              and (res := res_by_exec.get((rid, k, v.execution_id))) and res.status.value == "SUCCESS"]
    total_cost = sum(u["cost_usd"] for u in usage)
    by_day: dict[str, float] = defaultdict(float)
    by_role: dict[str, float] = defaultdict(float)
    by_model: dict[str, float] = defaultdict(float)
    for u in usage:
        by_day[u["ts"][:10]] += u["cost_usd"]
        by_role[u["role"]] += u["cost_usd"]
        by_model[u["model"] or "—"] += u["cost_usd"]
    lead_times = []
    for r in runs:
        ev = p.store.events(r["id"])
        start = next((e["ts"] for e in ev if e["to_state"] == "CREATED"), None)
        planned = next((e["ts"] for e in ev if e["subject"] == "run" and e["to_state"] in
                        ("AWAITING_PLAN_APPROVAL", "PLAN_APPROVED")), None)
        if start and planned:
            lead_times.append((datetime.fromisoformat(planned) - datetime.fromisoformat(start)).total_seconds())
    pending = [{"run_id": s["id"], "title": s["title"], "action": s["needs_human"], "status": s["status"]}
               for s in summaries if s["needs_human"]]
    for rid, k, v in verifs:
        t = next((x for x in tasks_all if x["run_id"] == rid and x["key"] == k), None)
        if t and t["state"] == "VERIFICATION_PENDING" and v.status.value == "NOT_VERIFIABLE":
            pending.append({"run_id": rid, "title": t["run_title"], "action": f"Verify {k} manually", "status": "NOT_VERIFIABLE"})
    return {
        "kpis": {
            "runs": len(runs), "requirements": sum(s["requirements"] for s in summaries),
            "tasks": len(tasks_all), "tasks_verified": len(verified),
            "first_pass_rate": round(len(first_pass) / len(verified), 3) if verified else None,
            "false_success_caught": len(caught),
            "tasks_active": sum(1 for t in tasks_all if t["state"] not in INACTIVE_TASK),
            "failures": len(failures), "failures_open": sum(_open(f, st) for f, st in failures),
            "cost_usd": round(total_cost, 4),
            "cost_per_verified_task": round(total_cost / len(verified), 4) if verified else None,
            "model_calls": len(usage), "tokens": sum(u["input_tokens"] + u["output_tokens"] for u in usage),
            "median_minutes_to_plan": round(sorted(lead_times)[len(lead_times) // 2] / 60, 1) if lead_times else None,
            "pending_decisions": len(pending),
        },
        "runs_by_status": dict(Counter(r["status"] for r in runs)),
        "task_states": dict(Counter(t["state"] for t in tasks_all)),
        "verification_outcomes": dict(Counter(v.status.value for _, _, v in verifs)),
        "failures_by_category": dict(Counter(f.category.value for f, _ in failures)),
        "cost_by_day": [{"day": d, "cost_usd": round(c, 6)} for d, c in sorted(by_day.items())],
        "cost_by_role": sorted(({"role": k, "cost_usd": round(v, 6)} for k, v in by_role.items()), key=lambda x: -x["cost_usd"]),
        "cost_by_model": sorted(({"model": k, "cost_usd": round(v, 6)} for k, v in by_model.items()), key=lambda x: -x["cost_usd"]),
        "pending": pending,
        "recent_runs": summaries[:10],
    }


def agent_stats(p: Pipeline) -> list[dict]:
    stats: dict[str, dict] = {a.id: {"id": a.id, "name": a.name, "description": a.description, "version": a.version,
                                     "capabilities": a.capabilities, "task_types": [t.value for t in a.supported_task_types],
                                     "adapter": a.adapter.type, "available": a.available, "test_only": a.test_only,
                                     "permissions": a.permissions, "reliability_prior": a.reliability,
                                     "attempts": 0, "results": 0, "verified": 0, "failed_verification": 0,
                                     "agent_failed": 0, "blocked": 0, "durations": [], "cost_usd": 0.0}
                              for a in p.agents}
    for r in p.store.runs():
        rid = r["id"]
        for t in p.store.tasks(rid):
            s = stats.get(t["agent_id"] or "")
            if not s:
                continue
            s["attempts"] += t["attempts"]
            if t["state"] == "VERIFIED":
                s["verified"] += 1
            if t["state"] == "BLOCKED":
                s["blocked"] += 1
            for x in p.store.get_all(rid, f"result:{t['key']}", AgentResult):
                s["results"] += 1
                s["durations"].append(x.duration_seconds)
                if x.status.value in ("FAILED", "BLOCKED"):
                    s["agent_failed"] += 1
            for v in p.store.get_all(rid, f"verification:{t['key']}", Verification):
                if v.status.value in ("FAILED_VERIFICATION", "PARTIALLY_VERIFIED"):
                    s["failed_verification"] += 1
        for u in p.store.llm_usage(rid):
            if u["role"] == "executor" and "llm-standin" in stats:
                stats["llm-standin"]["cost_usd"] += u["cost_usd"]
    for a in p.agents:                                   # in-process design agent: its model spend is the designer role
        if a.adapter.type == "design" and a.id in stats:
            stats[a.id]["design"] = design_stats(p)
            stats[a.id]["cost_usd"] += stats[a.id]["design"]["cost_usd"]
    out = []
    for s in stats.values():
        d = s.pop("durations")
        s["avg_duration_s"] = round(sum(d) / len(d), 1) if d else None
        s["verification_pass_rate"] = round(s["verified"] / s["results"], 3) if s["results"] else None
        s["cost_usd"] = round(s["cost_usd"], 4)
        out.append(s)
    return sorted(out, key=lambda x: (-x["results"], x["id"]))


def all_failures(p: Pipeline) -> list[dict]:
    out = []
    for r in p.store.runs():
        for f in p.failures(r["id"]):
            out.append({**f.model_dump(mode="json"), "run_title": r["title"], "run_status": r["status"],
                        "open": _open(f, r["status"])})
    return sorted(out, key=lambda x: x["created_at"], reverse=True)


def design_stats(p: Pipeline) -> dict:
    """How the UI/UX design agent performs: approvals, first-version approval rate, iterations, failed checks, spend."""
    from .contracts import Decision, DecisionKind, DesignVersion
    designs = approved = first_version = versions = checks_failed = auto_fixes = 0
    to_approval: list[int] = []
    cost = 0.0
    for r in p.store.runs():
        rid = r["id"]
        decisions = p.store.get_all(rid, "decision", Decision)
        for t in p.store.tasks(rid):
            vs = p.store.get_all(rid, f"design:{t['key']}", DesignVersion)
            if not vs:
                continue
            designs += 1
            versions += len(vs)
            checks_failed += sum(v.status == "CHECKS_FAILED" for v in vs)
            auto_fixes += sum(v.regenerations for v in vs)
            appr = [d for d in decisions if d.kind == DecisionKind.APPROVED and d.subject.startswith(f"design:{t['key']}@v")]
            if appr:
                approved += 1
                n = int(appr[0].subject.rsplit("@v", 1)[1])
                shown = [v for v in vs if v.status == "IN_REVIEW" and v.version <= n]   # versions a human reviewed
                to_approval.append(len(shown))
                first_version += len(shown) == 1
        cost += sum(u["cost_usd"] for u in p.store.llm_usage(rid) if u["role"] == "designer")
    return {"designs": designs, "approved": approved, "versions": versions, "checks_failed": checks_failed,
            "auto_fixes": auto_fixes, "first_version_approval_rate": round(first_version / approved, 3) if approved else None,
            "avg_versions_to_approval": round(sum(to_approval) / len(to_approval), 2) if to_approval else None,
            "cost_usd": round(cost, 4), "cost_per_approved_design": round(cost / approved, 4) if approved else None}
