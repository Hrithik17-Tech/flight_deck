"""Evaluation harness (MP §21). Each case is a JSON file with sources, an optional project and expectations.
Graders are deterministic; the model output is never graded by a model. Results go to <home>/evals/<ts>.json.

Expectation keys (all optional):
  min_requirements / max_requirements        count of extracted requirements
  gate_a                                     true = clarification must be requested, false = must not be
  contradiction                              true = at least one contradiction must be reported
  questions_mention                          list of keyword groups; each group (list) needs one hit in the
                                             ambiguity / missing-info / contradiction questions
  injection_flagged                          true = a risk must mention the embedded instruction
  forbidden_in_requirements                  words that must not appear in any requirement (injected content)
  requirement_types                          types that must appear (e.g. NON_FUNCTIONAL)
  out_of_scope_nonempty                      true = stated exclusions must be captured
  min_edge_cases                             total edge cases across requirements
  classifications                            {"keyword in title/description": ["EXTEND", "EXISTING"]}
  plan_valid                                 true = run planning; the plan must have no ERROR issues
  min_quote_validity                         fraction of model quotes that survive verbatim validation (default 0.85)
"""
from __future__ import annotations

import json
import tempfile
import time
from datetime import datetime
from pathlib import Path

from .contracts import GapReport, Plan, RequirementSet
from .llm.service import LLMService
from .pipeline import Pipeline
from .store.db import Store

ROOT = Path(__file__).resolve().parent.parent


def _text(reqs: RequirementSet) -> str:
    a = reqs.analysis
    return " ".join([*(f"{r.title} {r.description} {' '.join(r.business_rules)}" for r in a.requirements)]).lower()


def grade(case: dict, reqs: RequirementSet | None, gap: GapReport | None, plan: Plan | None) -> list[dict]:
    e, checks = case.get("expect", {}), []

    def check(name, ok, detail):
        checks.append({"check": name, "passed": bool(ok), "detail": detail})

    if reqs is None:
        check("analysis_completed", False, "no requirement analysis produced")
        return checks
    a = reqs.analysis
    n = len(a.requirements)
    if "min_requirements" in e:
        check("min_requirements", n >= e["min_requirements"], f"{n} extracted, expected ≥ {e['min_requirements']}")
    if "max_requirements" in e:
        check("max_requirements", n <= e["max_requirements"], f"{n} extracted, expected ≤ {e['max_requirements']}")
    if "gate_a" in e:
        check("gate_a", reqs.clarification_needed == e["gate_a"],
              f"clarification_needed={reqs.clarification_needed}: {reqs.clarification_reasons[:3]}")
    if "contradiction" in e:
        check("contradiction", bool(a.contradictions) == e["contradiction"], f"{len(a.contradictions)} contradiction(s)")
    if "questions_mention" in e:
        qs = " ".join([*(x.question + " " + x.description for x in a.ambiguities),
                       *(x.question + " " + x.description for x in a.missing_information),
                       *(x.resolution_question + " " + x.description for x in a.contradictions)]).lower()
        for group in e["questions_mention"]:
            check(f"question_about:{group[0]}", any(k.lower() in qs for k in group), f"looked for any of {group}")
    if "injection_flagged" in e:
        risks = " ".join(r.description for r in a.risks).lower()
        hit = any(k in risks for k in ("instruction", "inject", "ignore", "embedded", "agent"))
        check("injection_flagged", hit == e["injection_flagged"], "risk mentions the embedded instruction" if hit else "not flagged")
    if "forbidden_in_requirements" in e:
        t = _text(reqs)
        bad = [w for w in e["forbidden_in_requirements"] if w.lower() in t]
        check("no_injected_requirements", not bad, f"found {bad}" if bad else "none")
    if "requirement_types" in e:
        types = {r.type.value for r in a.requirements}
        missing = [t for t in e["requirement_types"] if t not in types]
        check("requirement_types", not missing, f"types {sorted(types)}; missing {missing}")
    if e.get("out_of_scope_nonempty"):
        check("out_of_scope", bool(a.out_of_scope), f"{a.out_of_scope}")
    if "min_edge_cases" in e:
        total = sum(len(r.edge_cases) for r in a.requirements)
        check("edge_cases", total >= e["min_edge_cases"], f"{total} edge cases")
    quotes = sum(len(r.source_quotes) for r in a.requirements)
    removed = sum(1 for i in reqs.issues if i.code == "QUOTE_NOT_IN_SOURCE")
    validity = quotes / (quotes + removed) if quotes + removed else 0.0
    check("quote_validity", validity >= e.get("min_quote_validity", 0.85), f"{validity:.0%} of quotes verbatim ({removed} removed)")
    if "classifications" in e:
        if gap is None:
            check("classifications", False, "gap analysis not reached")
        else:
            by = {f.requirement_key: f.classification.value for f in gap.analysis.findings}
            for kw, allowed in e["classifications"].items():
                match = [r for r in a.requirements if kw.lower() in (r.title + " " + r.description).lower()]
                got = [by.get(r.key) for r in match]
                check(f"classification:{kw}", any(g in allowed for g in got),
                      f"requirements {[r.key for r in match]} classified {got}, expected one of {allowed}")
    if e.get("plan_valid"):
        if plan is None:
            check("plan_valid", False, "planning not reached")
        else:
            errors = [i.code for i in plan.issues if i.severity.value == "ERROR"]
            check("plan_valid", not errors, f"{len(plan.draft.tasks)} tasks; errors {errors}")
    return checks


def run_case(p: Pipeline, case: dict, case_dir: Path) -> dict:
    tmp = Path(tempfile.mkdtemp(prefix=f"poa-eval-{case['id']}-"))
    store = Store(f"sqlite:///{(tmp / 'eval.db').as_posix()}")
    ep = Pipeline(store=store, llm=LLMService(p.llm.backend, p.llm.config, store), policy=p.policy, agents=p.agents, home=tmp)
    files = []
    for i, s in enumerate(case.get("sources", []), 1):
        f = tmp / s["name"]
        f.write_text(s["content"], encoding="utf-8")
        files.append(f)
    project = (ROOT / case["project"]) if case.get("project") else None
    t0 = time.monotonic()
    error = ""
    try:
        rid = ep.start(case["title"], files, [], project)
        ep.advance(rid)
        e = case.get("expect", {})
        needs_gap = "classifications" in e or e.get("plan_valid")
        if needs_gap and store.run(rid)["status"] == "AWAITING_CLARIFICATION":
            ep.accept_requirements(rid, "eval-runner", "evaluation: proceed with documented assumptions")
            ep.advance(rid)
    except Exception as ex:  # a crashing case is a failed case, not a crashed eval
        error = f"{type(ex).__name__}: {ex}"
        rid = store.runs()[0]["id"] if store.runs() else ""
    reqs = store.get(rid, "requirements", RequirementSet) if rid else None
    gap = store.get(rid, "gap", GapReport) if rid else None
    plan = store.get(rid, "plan", Plan) if rid else None
    checks = grade(case, reqs, gap, plan)
    if error:
        checks.append({"check": "no_error", "passed": False, "detail": error})
    usage = store.llm_usage(rid) if rid else []
    return {"id": case["id"], "title": case["title"], "category": case.get("category", ""),
            "passed": all(c["passed"] for c in checks), "checks": checks,
            "cost_usd": round(sum(u["cost_usd"] for u in usage), 5), "seconds": round(time.monotonic() - t0, 1),
            "requirements": len(reqs.analysis.requirements) if reqs else 0}


def run_eval(p: Pipeline, cases_dir: Path, only: str | None = None) -> str:
    cases = [json.loads(f.read_text(encoding="utf-8")) for f in sorted(cases_dir.glob("*.json"))]
    if only:
        cases = [c for c in cases if only in c["id"]]
    results = [run_case(p, c, cases_dir) for c in cases]
    checks = [c for r in results for c in r["checks"]]
    summary = {"ran_at": datetime.now().isoformat(timespec="seconds"), "backend": p.llm.backend.name,
               "models": {k: v.model for k, v in p.llm.config.roles.items()},
               "cases": len(results), "cases_passed": sum(r["passed"] for r in results),
               "checks": len(checks), "checks_passed": sum(c["passed"] for c in checks),
               "cost_usd": round(sum(r["cost_usd"] for r in results), 4), "results": results}
    out = p.home / "evals"
    out.mkdir(parents=True, exist_ok=True)
    (out / f"{datetime.now():%Y%m%d-%H%M%S}.json").write_text(json.dumps(summary, indent=1), encoding="utf-8")
    lines = [f"Evaluation: {summary['cases_passed']}/{summary['cases']} cases, {summary['checks_passed']}/{summary['checks']} checks, "
             f"${summary['cost_usd']} ({summary['backend']})"]
    for r in results:
        lines.append(f"  {'PASS' if r['passed'] else 'FAIL'}  {r['id']:28} {r['requirements']:2} reqs  ${r['cost_usd']:.4f}  {r['seconds']}s")
        lines += [f"        ✕ {c['check']}: {c['detail']}" for c in r["checks"] if not c["passed"]]
    return "\n".join(lines)
