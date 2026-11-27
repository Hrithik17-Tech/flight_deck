"""The POA sub-agents and how each one is checked: one place that names every specialist in the parsing pipeline,
the verifier that checks its output, and its live track record (for the dashboard and /api/subagents).

Layer 1 - intake:   one parser sub-agent per format (poa.intake.parsers), checked by the parse verifier.
Layer 2 - analysis: vision, requirement analyst, gap analyst and planner (model roles), each checked by
                    deterministic validators before anything they produce is used.
Layer 3 - delivery: router, and the task verifier that independently checks every executor's result.
"""
from __future__ import annotations

from collections import Counter, defaultdict

from .contracts import IntakeVerification, RequirementSet, Verification
from .intake.parsers import PARSERS

MODEL_SUBAGENTS = [
    {"id": "vision", "name": "Image transcriber", "layer": "analysis", "kind": "model", "roles": ["vision"],
     "purposes": ["image transcription"],
     "does": "Transcribes screenshots, whiteboards and diagrams region by region",
     "checked_by": "Injection guard; output marked model-derived, so nothing it reads can be CONFIRMED"},
    {"id": "requirement-analyst", "name": "Requirement analyst", "layer": "analysis", "kind": "model", "roles": ["analyst"],
     "purposes": ["requirement analysis", "requirement change analysis"],
     "does": "Extracts objectives, requirements, criteria, ambiguities, contradictions and risks with verbatim quotes",
     "checked_by": "Quote verifier (every quote must exist verbatim in a segment), requirement-coverage check "
                   "(every 'must/shall/should' segment covered), injection guard, Gate A"},
    {"id": "gap-analyst", "name": "Gap & impact analyst", "layer": "analysis", "kind": "model", "roles": ["analyst"],
     "purposes": ["gap & impact analysis"],
     "does": "Classifies each requirement against the project as NEW / EXISTING / PARTIAL / CONFLICT with evidence",
     "checked_by": "Evidence validator (cited files and symbols must exist; EXISTING needs proof), knowledge provenance"},
    {"id": "planner", "name": "Planner", "layer": "analysis", "kind": "model", "roles": ["planner"], "purposes": ["solution", "change delta"],
     "does": "Breaks the accepted requirements into a task DAG with contracts and acceptance criteria",
     "checked_by": "DAG validator (cycles, coverage of every requirement, proof tasks for EXISTING), Gate B"},
]
DELIVERY_SUBAGENTS = [
    {"id": "router", "name": "Agent router", "layer": "delivery", "kind": "deterministic",
     "does": "Picks the executor per task by capability, measured reliability, cost and policy",
     "checked_by": "Policy engine (approval modes, risk floors) and Gate B"},
    {"id": "task-verifier", "name": "Task verifier", "layer": "delivery", "kind": "model + deterministic", "roles": ["verifier"],
     "purposes": ["verification"],
     "does": "Independently verifies every executor result: diff vs claims, tests, evidence per criterion, fail-before check",
     "checked_by": "Deterministic verdict (L4): a model opinion alone can never mark a task verified"},
]


def overview(p) -> dict:
    """Sub-agent registry with live statistics across all runs."""
    usage = [u for r in p.store.runs() for u in p.store.llm_usage(r["id"])]
    parse = defaultdict(lambda: {"documents": 0, "PASS": 0, "WARN": 0, "FAIL": 0, "coverage": []})
    verifier = Counter()
    analyst_issues = Counter()
    task_verdicts = Counter()
    for r in p.store.runs():
        rid = r["id"]
        iv = p.store.get(rid, "intake_verification", IntakeVerification)
        for d in (iv.documents if iv else []):
            s = parse[d.parser]
            s["documents"] += 1
            s[d.verdict] += 1
            if d.coverage is not None:
                s["coverage"].append(d.coverage)
            verifier[d.verdict] += 1
            verifier["checks"] += len(d.checks)
        reqs = p.store.get(rid, "requirements", RequirementSet)
        for i in (reqs.issues if reqs else []):
            analyst_issues[i.code] += 1
        for t in p.store.tasks(rid):
            v = p.store.get(rid, f"verification:{t['key']}", Verification)
            if v:
                task_verdicts[v.status.value] += 1

    def model_stats(roles, purposes):
        rows = [u for u in usage if u["role"] in roles and any(u["purpose"].startswith(x) for x in purposes)]
        return {"calls": len(rows), "errors": sum(1 for u in rows if u["status"] in ("error", "invalid")),
                "cost_usd": round(sum(u["cost_usd"] for u in rows), 4),
                "avg_latency_s": round(sum(u["latency_ms"] for u in rows) / len(rows) / 1000, 1) if rows else None}

    parsers = []
    for a in PARSERS:
        s = parse.get(a.id, {"documents": 0, "PASS": 0, "WARN": 0, "FAIL": 0, "coverage": []})
        cov = s["coverage"]
        parsers.append({"id": a.id, "name": a.name, "layer": "intake", "kind": "deterministic" if a.id != "image-vision"
                        else "model", "extensions": list(a.extensions), "does": a.description,
                        "checked_by": "Parse verifier: independent re-read of the raw file; coverage, fidelity, anchors",
                        "documents": s["documents"], "pass": s["PASS"], "warn": s["WARN"], "fail": s["FAIL"],
                        "avg_coverage": round(sum(cov) / len(cov), 4) if cov else None})
    quote_codes = ("QUOTE_NOT_IN_SOURCE", "QUOTE_TOO_SHORT", "QUOTE_TRIMMED", "QUOTE_SEGMENT_CORRECTED", "UNSUPPORTED_CONFIRMED")
    verifiers = [
        {"id": "parse-verifier", "name": "Parse verifier", "layer": "intake", "kind": "deterministic",
         "does": "Re-reads every raw file independently and checks the parser's segments: coverage (nothing lost), fidelity "
                 "(nothing invented), ids, anchors, encoding, injection",
         "verifies": "parser sub-agents", "documents": sum(v for k, v in verifier.items() if k != "checks"),
         "pass": verifier["PASS"], "warn": verifier["WARN"], "fail": verifier["FAIL"], "checks": verifier["checks"]},
        {"id": "requirement-validator", "name": "Requirement validator", "layer": "analysis", "kind": "deterministic",
         "does": "Checks every quote verbatim against the segments, caps unsupported confidence, blocks injected text, and "
                 "reports segments that state a need but were not extracted",
         "verifies": "requirement analyst",
         "quote_corrections": sum(analyst_issues[c] for c in quote_codes),
         "possibly_missed": analyst_issues["POSSIBLY_MISSED_REQUIREMENT"],
         "injection_blocked": analyst_issues["REQUIREMENT_FROM_INJECTED_TEXT"] + analyst_issues["PROMPT_INJECTION_SUSPECTED"]},
    ]
    models = [{**m, **model_stats(m["roles"], m["purposes"])} for m in MODEL_SUBAGENTS]
    delivery = [{**d, **(model_stats(d["roles"], d["purposes"]) if d.get("roles") else {}),
                 **({"verdicts": dict(task_verdicts)} if d["id"] == "task-verifier" else {})} for d in DELIVERY_SUBAGENTS]
    try:                                   # layer 4, owned by the requester API module (optional)
        from .requesters import REQUESTER_SUBAGENTS
        requester = [dict(x) for x in REQUESTER_SUBAGENTS]
    except ImportError:
        requester = []
    return {"parsers": parsers, "verifiers": verifiers, "models": models, "delivery": delivery, "requester": requester}
