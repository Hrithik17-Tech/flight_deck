"""Run report (MP §14, §29). Assembled only from stored records — no model writes any fact here."""
from __future__ import annotations

from .contracts import Classification, Decision, GapReport, Plan, RequirementSet, Severity
from .pipeline import SourceSet
from .store.db import Store


def _md(s: str) -> str:
    return s.replace("|", "\\|").replace("\n", " ")


def build_report(store: Store, rid: str) -> str:
    run = store.run(rid)
    src = store.get(rid, "sources", SourceSet)
    reqs = store.get(rid, "requirements", RequirementSet)
    gap = store.get(rid, "gap", GapReport)
    plan = store.get(rid, "plan", Plan)
    decisions = store.get_all(rid, "decision", Decision)
    tasks = {t["key"]: t for t in store.tasks(rid)}
    usage = store.llm_usage(rid)
    L: list[str] = [f"# POA run report — {run['title']}", "",
                    f"| Run | Project | Status | Approval mode | Updated |", "|---|---|---|---|---|",
                    f"| `{rid}` | {run['project_id']} | **{run['status']}** | {run['approval_mode']} | {run['updated_at']} |", ""]
    if run["waiting_for"]:
        L += [f"> Waiting for a model response: `{run['waiting_for']}`", ""]

    if src:
        L += ["## Sources", "", "| Doc | Kind | Title | Segments | Warnings |", "|---|---|---|---|---|"]
        L += [f"| {d.id} | {d.kind.value} | {_md(d.title)} | {len(d.segments)} | {_md('; '.join(d.warnings)) or '—'} |"
              for d in src.documents]
        L.append("")

    if reqs:
        a = reqs.analysis
        L += [f"## Requirement understanding (v{reqs.version})", "", f"**Business problem.** {a.business_problem}", "",
              f"**Summary.** {a.document_summary}", ""]
        if a.objectives:
            L += ["**Objectives**", ""] + [f"- {o.id} ({o.confidence.value}): {o.statement} → {o.expected_outcome}"
                                           for o in a.objectives] + [""]
        cls = {f.requirement_key: f.classification.value for f in gap.analysis.findings} if gap else {}
        L += ["| Key | Title | Type | Priority | Confidence | Risk | Gap | Criteria |", "|---|---|---|---|---|---|---|---|"]
        L += [f"| {r.key} | {_md(r.title)} | {r.type.value} | {r.priority.value} | {r.confidence.value} | "
              f"{r.risk.value} | {cls.get(r.key, '—')} | {len(r.acceptance_criteria)} |" for r in a.requirements]
        L.append("")
        if reqs.clarification_reasons:
            L += ["### Gate A — questions that need an answer", ""] + [f"- {q}" for q in reqs.clarification_reasons] + [""]
        for title, items in (("Ambiguities", [f"{x.id} [{x.impact.value}] {x.description} — *{x.question}*" for x in a.ambiguities]),
                             ("Contradictions", [f"{x.id} {x.description} ({', '.join(x.requirement_keys)}) — *{x.resolution_question}*" for x in a.contradictions]),
                             ("Missing information", [f"{x.id} [{x.impact.value}] {x.description} — *{x.question}*" for x in a.missing_information]),
                             ("Assumptions", [f"{x.id} {x.statement} (basis: {x.basis}; risk if wrong: {x.risk_if_wrong.value})" for x in a.assumptions]),
                             ("Risks", [f"{x.id} [{x.level.value}] {x.description} — mitigation: {x.mitigation}" for x in a.risks]),
                             ("Out of scope", a.out_of_scope)):
            if items:
                L += [f"### {title}", ""] + [f"- {_md(i)}" for i in items] + [""]

    if gap:
        p = gap.profile
        L += [f"## Project analysis & gap (v{gap.version})", "",
              f"Mode **{p.mode}**" + (f", revision `{p.revision}`, {p.file_count} files, languages {p.languages}, "
                                      f"{p.symbol_count} symbols, {p.route_count} routes, {p.sql_object_count} SQL objects"
                                      if p.mode == "existing" else ""), ""]
        if p.tech_stack:
            L += ["Tech stack: " + "; ".join(f"{t.name} (`{t.evidence}`)" for t in p.tech_stack[:12]), ""]
        L += [f"**Summary.** {gap.analysis.summary}", "", "| Req | Classification | Rationale | Evidence |", "|---|---|---|---|"]
        ev = {e.id: e for e in gap.evidence}
        for f in gap.analysis.findings:
            refs = ", ".join(f"{e} `{ev[e].path}:{ev[e].line}`" for e in f.evidence_ids if e in ev) or "—"
            L.append(f"| {f.requirement_key} | **{f.classification.value}** | {_md(f.rationale)} | {refs} |")
        L.append("")
        impacts = [(f.requirement_key, i) for f in gap.analysis.findings for i in f.impacts] + \
                  [("cross-cutting", i) for i in gap.analysis.cross_cutting_impacts]
        if impacts:
            L += ["### Impact", "", "| Req | Area | Component | Severity | Regression risk | Validation |", "|---|---|---|---|---|---|"]
            L += [f"| {k} | {i.area.value} | {_md(i.component)} | {i.severity.value} | {i.regression_risk.value} | "
                  f"{_md(i.validation_approach)} |" for k, i in impacts]
            L.append("")
        if gap.analysis.architecture_notes:
            L += ["### Architecture notes", ""] + [f"- {_md(n)}" for n in gap.analysis.architecture_notes] + [""]

    if plan:
        s = plan.draft.solution
        L += [f"## Proposed solution & plan (v{plan.version})", "", f"**Approach.** {s.summary}", "",
              f"**Why.** {s.approach_rationale}", ""]
        if s.reuse:
            L += ["**Reuse:** " + "; ".join(s.reuse), ""]
        for alt in s.alternatives:
            L += [f"- *Alternative — {alt.name}:* {alt.description} Not chosen: {alt.why_not_chosen}"]
        assign = {a.task_key: a for a in plan.assignments}
        L += ["", "| Task | Title | Type | Requirements | Depends on | Agent | Risk | State |", "|---|---|---|---|---|---|---|---|"]
        for t in plan.draft.tasks:
            a = assign[t.key]
            agent = a.agent_id or f"**none** (missing {', '.join(a.missing_capabilities)})"
            L.append(f"| {t.key} | {_md(t.title)} | {t.type.value} | {', '.join(t.requirement_keys)} | "
                     f"{', '.join(t.depends_on) or '—'} | {agent} | {plan.task_risk[t.key].value} | "
                     f"{tasks.get(t.key, {}).get('state', 'not issued')} |")
        L += ["", "Parallel waves: " + " → ".join("[" + ", ".join(w) + "]" for w in plan.waves), "", "```mermaid", "flowchart LR"]
        for t in plan.draft.tasks:
            L.append(f'  {t.key.replace("-", "")}["{t.key} {t.title[:40].replace(chr(34), "")}"]')
            L += [f'  {d.replace("-", "")} --> {t.key.replace("-", "")}' for d in t.depends_on]
        L += ["```", ""]
        if plan.approval_reasons:
            L += ["### Gate B — approval", ""] + [f"- {_md(r)}" for r in plan.approval_reasons] + [""]

        # Requirement coverage matrix (MP §29)
        L += ["## Requirement coverage matrix", "", "| Requirement | Analysis | Planned tasks | Task states | Verification | Status |",
              "|---|---|---|---|---|---|"]
        cls = {f.requirement_key: f.classification for f in gap.analysis.findings} if gap else {}
        for r in reqs.analysis.requirements:
            ts = [t.key for t in plan.draft.tasks if r.key in t.requirement_keys]
            states = [tasks[k]["state"] for k in ts if k in tasks]
            verified = bool(states) and all(s == "VERIFIED" for s in states)
            if cls.get(r.key) == Classification.EXISTING:
                status = "SATISFIED BY EXISTING CODE"
            elif not ts:
                status = "**NOT COVERED**"
            else:
                status = "VERIFIED" if verified else ("PLANNED" if not states else "IN PROGRESS")
            L.append(f"| {r.key} {_md(r.title)} | {cls.get(r.key, Classification.UNKNOWN).value if cls else '—'} | "
                     f"{', '.join(ts) or '—'} | {', '.join(states) or '—'} | {'yes' if verified else 'not yet'} | {status} |")
        L.append("")

    issues = [("requirements", i) for i in (reqs.issues if reqs else [])] + \
             [("gap", i) for i in (gap.issues if gap else [])] + [("plan", i) for i in (plan.issues if plan else [])]
    if issues:
        L += ["## Validation issues (deterministic checks)", "", "| Stage | Severity | Code | Subject | Message | Action taken |",
              "|---|---|---|---|---|---|"]
        order = {Severity.ERROR: 0, Severity.WARNING: 1, Severity.INFO: 2}
        for stage, i in sorted(issues, key=lambda x: order[x[1].severity]):
            L.append(f"| {stage} | {i.severity.value} | {i.code} | {i.subject} | {_md(i.message)} | {_md(i.action_taken) or '—'} |")
        L.append("")
    if decisions:
        L += ["## Decisions", ""] + [f"- {d.id} {d.created_at} **{d.kind.value}** {d.subject} by {d.actor}: {_md(d.reason)}"
                                    for d in decisions] + [""]
    if usage:
        cost = sum(u["cost_usd"] for u in usage)
        L += ["## Model usage", "", "| Purpose | Backend | Model | Status | In | Out | Cost $ | ms |", "|---|---|---|---|---|---|---|---|"]
        L += [f"| {u['purpose']} | {u['backend']} | {u['model']} | {u['status']} | {u['input_tokens']} | "
              f"{u['output_tokens']} | {u['cost_usd']:.4f} | {u['latency_ms']} |" for u in usage]
        L += ["", f"Total cost: ${cost:.4f}", ""]
    return "\n".join(L)
