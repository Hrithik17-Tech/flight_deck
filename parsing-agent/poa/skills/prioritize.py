"""Prioritiser sub-agent: decides which READY tasks go first when there are more tasks than parallel slots.

Deterministic and explained: every score comes with the reasons that produced it, so a human can see why one task
ran before another. Ingredients:

* business priority   MUST > SHOULD > COULD of the requirement the task delivers
* critical path       tasks that unblock many others (transitively) or start a long chain go first
* fail fast           high-risk tasks surface problems early, while there is still time to react
* human latency       tasks that end at a human gate (UI design review) start early, people are slow
* proof first         tasks that prove EXISTING / verification claims unblock confident planning
* aging               a task that keeps waiting gains priority, so nothing starves
* retry damping       a task that keeps failing yields to fresh work instead of hogging a slot
"""
from __future__ import annotations

from datetime import datetime, timezone

PRIORITY_POINTS = {"MUST": 40, "SHOULD": 25, "COULD": 10, "WONT": 0, "UNKNOWN": 15}
RISK_POINTS = {"LOW": 0, "MEDIUM": 4, "HIGH": 10, "CRITICAL": 15}
HUMAN_GATED = {"UI_DESIGN"}
PROOF = {"TESTING", "VERIFICATION", "CODE_ANALYSIS"}
AGING_PER_MIN, AGING_CAP = 0.5, 20
RETRY_PENALTY = 4


def _downstream(deps: dict[str, list[str]]) -> tuple[dict[str, int], dict[str, int]]:
    """For each task: number of tasks that (transitively) wait for it, and the longest chain that starts at it.
    Iterative with a visited guard, so even a cyclic plan (rejected elsewhere) cannot recurse forever."""
    children: dict[str, list[str]] = {k: [] for k in deps}
    for k, ds in deps.items():
        for d in ds:
            children.setdefault(d, []).append(k)
    count, depth = {}, {}
    for k in children:
        seen, stack = set(), list(children[k])
        while stack:
            c = stack.pop()
            if c not in seen and c != k:
                seen.add(c)
                stack.extend(children.get(c, []))
        count[k] = len(seen)
    order, mark = [], {}
    for k in children:                       # longest path via DFS post-order, cycle-safe
        stack = [(k, iter(children[k]))]
        mark[k] = mark.get(k, 1)
        while stack:
            node, it = stack[-1]
            nxt = next(it, None)
            if nxt is None:
                stack.pop()
                depth[node] = 1 + max((depth.get(c, 0) for c in children.get(node, []) if mark.get(c) == 2), default=0)
                mark[node] = 2
            elif mark.get(nxt) is None:
                mark[nxt] = 1
                stack.append((nxt, iter(children.get(nxt, []))))
    return count, depth


def score_tasks(tasks: list[dict], req_priority: dict[str, str] | None = None, now: datetime | None = None) -> list[dict]:
    """`tasks`: dicts with key, priority, risk, type, depends_on, requirement_keys, state, attempts, ready_since (ISO).
    Returns them sorted best-first, each with `score` and `reasons`."""
    now = now or datetime.now(timezone.utc)
    req_priority = req_priority or {}
    deps = {t["key"]: list(t.get("depends_on", [])) for t in tasks}
    unblocks, chain = _downstream(deps)
    out = []
    for t in tasks:
        reasons = []
        prios = [t.get("priority", "UNKNOWN")] + [req_priority.get(r, "UNKNOWN") for r in t.get("requirement_keys", [])]
        best = max(prios, key=lambda p: PRIORITY_POINTS.get(p, 0))
        s = PRIORITY_POINTS.get(best, 0)
        reasons.append(f"{best} priority +{PRIORITY_POINTS.get(best, 0)}")
        n = unblocks.get(t["key"], 0)
        if n:
            pts = min(30, 5 * n) + 3 * max(0, chain.get(t["key"], 1) - 1)
            s += pts
            reasons.append(f"unblocks {n} task(s), chain {chain.get(t['key'], 1)} +{pts}")
        r = RISK_POINTS.get(t.get("risk", "LOW"), 0)
        if r:
            s += r
            reasons.append(f"{t.get('risk')} risk: fail fast +{r}")
        if t.get("type") in HUMAN_GATED:
            s += 10
            reasons.append("ends at a human review: start early +10")
        elif t.get("type") in PROOF:
            s += 5
            reasons.append("proof / verification task +5")
        since = t.get("ready_since")
        if since:
            try:
                waited = (now - datetime.fromisoformat(since)).total_seconds() / 60
            except ValueError:
                waited = 0
            pts = min(AGING_CAP, max(0.0, waited) * AGING_PER_MIN)
            if pts >= 1:
                s += pts
                reasons.append(f"waiting {waited:.0f} min +{pts:.0f}")
        att = int(t.get("attempts") or 0)
        if att > 1:
            pen = RETRY_PENALTY * (att - 1)
            s -= pen
            reasons.append(f"attempt {att}: yields -{pen}")
        out.append({**t, "score": round(s, 1), "reasons": reasons})
    return sorted(out, key=lambda x: (-x["score"], x["key"]))


def prioritize_run(store, rid: str) -> list[dict]:
    """Scores the run's READY / RETRYING tasks from the stored plan."""
    from ..contracts import Plan, RequirementSet
    plan = store.get(rid, "plan", Plan)
    reqs = store.get(rid, "requirements", RequirementSet)
    planned = {t.key: t for t in plan.draft.tasks} if plan else {}
    req_priority = {r.key: r.priority.value for r in reqs.analysis.requirements} if reqs else {}
    tasks = []
    for row in store.tasks(rid):
        t = planned.get(row["key"])
        tasks.append({"key": row["key"], "state": row["state"], "attempts": row["attempts"], "agent_id": row["agent_id"],
                      "ready_since": row["updated_at"],
                      "priority": t.priority.value if t else "UNKNOWN", "risk": t.risk.value if t else "LOW",
                      "type": t.type.value if t else "", "depends_on": t.depends_on if t else [],
                      "requirement_keys": t.requirement_keys if t else [], "title": t.title if t else ""})
    scored = score_tasks(tasks, req_priority)
    return [t for t in scored if t["state"] in ("READY", "RETRYING")] + \
           [t for t in scored if t["state"] not in ("READY", "RETRYING")]
