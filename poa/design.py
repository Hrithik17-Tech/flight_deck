"""UI/UX Design Agent execution (adapter `design`): one design iteration per dispatch.

  existing UI inventory (deterministic) + design resource catalog filtered to the stack
  -> designer model: DesignerOutput (spec + self-contained interactive preview with simulated data)
  -> static checks (self-contained, no network APIs, banner, states, component evidence, dependency rule, tokens)
  -> rendered checks (Playwright: console errors, overflow at 1440/768/390, accessibility basics) when available
  -> bounded automatic regeneration with the failures as feedback (max 2)
  -> AgentResult carrying the DesignVersion; POA stores it as `design:<task>` and puts it in front of a human.

The preview is never trusted: it is served later only inside a sandboxed iframe with a strict CSP (see server)."""
from __future__ import annotations

import hashlib
import json
import re
import time
import uuid
from pathlib import Path

from .adapters import DispatchOutcome, inbox
from .contracts import (AgentManifest, AgentResult, ArtifactRef, ChangeLevel, ComponentApproach, DesignerOutput,
                        DesignVersion, EvidenceItem, PreviewCheck, ResultStatus, Severity, TaskContract, UIInventory,
                        ValidationIssue)
from .design_resources import catalog_prompt, check_dependencies, classify, load_catalog, project_stacks
from .intel.ui_inventory import inventory_brief, resolves, scan_ui
from .llm.service import LLMService

MAX_PREVIEW_BYTES = 400_000
MAX_REGENERATIONS = 2
REQUIRED_STATES = ("default",)
_EXTERNAL = re.compile(r"<script[^>]+\bsrc\s*=|<link[^>]+href\s*=\s*[\"']?(?:https?:)?//|@import\s+(?:url\()?[\"']?(?:https?:)?//|"
                       r"(?:src|href)\s*=\s*[\"'](?:https?:)?//|url\(\s*[\"']?(?:https?:)?//", re.I)
_NETWORK = re.compile(r"\bfetch\s*\(|XMLHttpRequest|\bWebSocket\b|\bEventSource\b|sendBeacon|\bimport\s*\(|"
                      r"\bwindow\.(?:parent|top|opener)\b|\bdocument\.cookie\b|localStorage|sessionStorage|indexedDB", re.I)
_COLOR = re.compile(r"#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b")

DESIGNER_SYSTEM = """You are the UI/UX Design Agent of a multi-agent software delivery system: a senior product
designer and front-end architect. You turn ONE approved requirement into a design a team can build, and an
interactive preview a business user can try before any code is written.

How you work
1. Understand the requirement, the business objective, the people who use it and the job they are doing. Design for
   that workflow: fewest steps, clear hierarchy, sensible defaults, no decorative clutter, no widgets without purpose.
2. Respect the existing product. <existing_ui> lists the real frameworks, design tokens, components, patterns and
   pages, with file:line citations. Extend that design language; do not redesign unrelated parts. For every component
   decide REUSE (use as is), EXTEND (modify), NEW, or REDESIGN (only if the requirement or the user asks, or it is
   fundamentally unsuitable). REUSE/EXTEND/REDESIGN must cite `existing_ref` as an exact "path:line" from
   <existing_ui>. Never invent a citation. Before NEW, check that nothing similar exists.
3. Research: <design_resources> lists the resources that fit this project's stack. IN_PROJECT first. A COMPATIBLE
   library may be proposed in `dependencies` only with a concrete justification (a human approves it); prefer none.
   REFERENCE sources are inspiration for patterns only: name the pattern in `inspiration`, never copy designs/assets.
4. Design every state the user can meet: default, loading, empty, error, success, validation errors, permissions.
   Design responsive behaviour for desktop (≥1024 px), tablet (768 px) and mobile (390 px) up front.
5. Accessibility is part of the design: semantic HTML, a visible label for every input, visible focus styles,
   keyboard operation, contrast ≥ 4.5:1 for text, never colour alone for status, touch targets ≥ 24 px.

The preview (`preview_html`)
- ONE complete, self-contained HTML document: <!doctype html>, inline <style> and <script> only. No external URLs of
  any kind (no CDNs, fonts, images, iframes). No fetch/XHR/WebSocket, no storage APIs, no window.parent/top. Icons:
  inline SVG. Images: CSS shapes or inline SVG placeholders labelled with what would be shown.
- Use the project's real tokens: copy the relevant CSS custom properties and component CSS from <existing_ui> so the
  preview looks like the product. Introduce a new token only when needed and list it in `new_tokens`.
- Realistic, clearly fictional SIMULATED data. A persistent banner at the top: "Preview — simulated data, no backend".
  Never present mock data as real.
- Interactive where it helps understanding: tabs switch, filters filter the sample rows, modals open and close,
  forms validate, buttons give feedback, multi-step flows advance.
- Every state in `states` must be reachable: give its container data-preview-state="<name>" and provide a small
  "Preview state" switcher (a labelled <select>) in the banner. Include data-preview-state="default".
- Use <main> and one <h1>. It must not scroll horizontally at 390 px (tables scroll inside their own container).

Iterations
- When <previous_version> and <feedback> are present, change only what the feedback asks for. Classify the request as
  POLISH (spacing, type, colour, alignment), COMPONENT (a component's layout/content), WORKFLOW (steps, navigation,
  interactions) or REDESIGN (rebuild the approach). Set `change_level`, list `changed_regions` and
  `changes_from_previous`. Everything not named stays as it was, especially `locked_decisions`, which you must carry
  over unchanged unless the feedback explicitly revokes one.
- First version: change_level INITIAL, changes_from_previous [].

Be honest in `limitations`: what the preview cannot show faithfully (real data volumes, performance, the real
framework's components, server validation, permissions)."""


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def design_dir(home: Path, run_id: str, key: str) -> Path:
    d = home / "designs" / run_id / key
    d.mkdir(parents=True, exist_ok=True)
    return d


def current_version(home: Path, run_id: str, key: str) -> DesignVersion | None:
    """The latest stored version (written by POA when it records a version), used as the base of an iteration."""
    p = home / "designs" / run_id / key / "current.json"
    if not p.is_file():
        return None
    try:
        return DesignVersion.model_validate_json(p.read_text(encoding="utf-8"))
    except ValueError:
        return None


def _feedback(contract: TaskContract) -> str:
    """The latest design feedback carried in the contract (user change requests and failed-check notes)."""
    notes = [x for x in contract.previous_attempts if x.strip()]
    return notes[-1] if notes else ""


def _context(contract: TaskContract) -> str:
    keep = {"title", "objective", "description", "context", "source_references", "existing_functionality",
            "required_modifications", "expected_outcome", "scope_in", "scope_out", "files_hint", "assumptions",
            "constraints", "business_rules", "edge_cases", "acceptance_criteria", "requirement_criteria"}
    return json.dumps(contract.model_dump(mode="json", include=keep), indent=1, ensure_ascii=False)


def build_prompt(contract: TaskContract, inv: UIInventory, resources: str, previous: DesignVersion | None,
                 feedback: str, fix_notes: list[str]) -> str:
    parts = [f"<design_task>\n{_context(contract)}\n</design_task>",
             f"<existing_ui>\n{inventory_brief(inv)}\n</existing_ui>",
             f"<design_resources>\n{resources}\n</design_resources>"]
    if previous is not None:
        prev = previous.output.model_dump(mode="json")
        parts.append(f"<previous_version number=\"{previous.version}\" status=\"{previous.status}\">\n"
                     f"{json.dumps(prev, ensure_ascii=False)[:120_000]}\n</previous_version>")
        parts.append(f"<locked_decisions>\n{json.dumps(previous.output.locked_decisions, ensure_ascii=False)}\n</locked_decisions>")
    if feedback:
        parts.append(f"<feedback>\n{feedback}\n</feedback>")
    if fix_notes:
        parts.append("<failed_checks>\nYour last output failed these deterministic checks. Fix them and change nothing "
                     "else:\n" + "\n".join(f"- {n}" for n in fix_notes) + "\n</failed_checks>")
    parts.append("Produce the design and the preview.")
    return "\n\n".join(parts)


def static_checks(out: DesignerOutput, inv: UIInventory, resource_rows: list[dict],
                  previous: DesignVersion | None) -> tuple[list[PreviewCheck], list[ValidationIssue]]:
    html = out.preview_html
    issues: list[ValidationIssue] = []
    checks: list[PreviewCheck] = []

    def add(name: str, ok: bool, detail_fail: str, detail_ok: str, blocking: bool = True, warn: bool = False):
        checks.append(PreviewCheck(name=name, status="PASS" if ok else ("WARN" if warn else "FAIL"),
                                   detail=detail_ok if ok else detail_fail, blocking=blocking))
    size = len(html.encode("utf-8"))
    add("size", size <= MAX_PREVIEW_BYTES, f"{size:,} bytes > {MAX_PREVIEW_BYTES:,}", f"{size:,} bytes")
    add("document", bool(re.search(r"<!doctype html", html, re.I)) and "<body" in html.lower(),
        "not a complete HTML document (<!doctype html> … <body>)", "complete HTML document")
    ext = _EXTERNAL.findall(html)
    add("self_contained", not ext, f"external resources referenced: {ext[:3]}", "no external resources")
    net = sorted({m.group(0) for m in _NETWORK.finditer(html)})
    add("no_network_or_storage_apis", not net, f"forbidden APIs used: {net}", "no network, storage or parent-window access")
    banner = re.search(r"simulated", html, re.I) and re.search(r"preview", html, re.I)
    add("simulated_data_banner", bool(banner), "missing the 'Preview — simulated data' banner", "simulated-data banner present")
    declared = {s.name for s in out.states}
    in_html = set(re.findall(r"data-preview-state\s*=\s*[\"']([^\"']+)", html))
    missing = sorted((declared | set(REQUIRED_STATES)) - in_html)
    add("states_declared", not missing, f"states without data-preview-state in the preview: {missing}",
        f"{len(in_html)} state(s) reachable: {sorted(in_html)}")
    # component decisions must cite real existing UI
    bad_refs = [c.name for c in out.components if c.approach != ComponentApproach.NEW and not inv.is_empty()
                and not resolves(inv, c.existing_ref)]
    add("component_evidence", not bad_refs,
        f"REUSE/EXTEND/REDESIGN without a resolvable existing_ref: {bad_refs}", "every reused/extended component cites real code")
    if not inv.is_empty():
        existing = {c.name.lower() for c in inv.components}
        dup = [c.name for c in out.components if c.approach == ComponentApproach.NEW and c.name.lower() in existing]
        for n in dup:
            issues.append(ValidationIssue(severity=Severity.WARNING, code="NEW_DUPLICATES_EXISTING", subject=n,
                                          message=f"'{n}' is marked NEW but a component with that name exists; reuse or extend it"))
    dep_issues = check_dependencies([d.model_dump() for d in out.dependencies], resource_rows)
    issues += dep_issues
    errs = [i for i in dep_issues if i.severity == Severity.ERROR]
    add("dependency_rule", not errs, "; ".join(i.message for i in errs), "no dependency or only justified, compatible ones")
    if inv.tokens:
        known = {t.value.lower() for t in inv.tokens} | {v.value.lower() for v in inv.palette}
        declared_new = " ".join(out.new_tokens).lower()
        stray = sorted({c.lower() for c in _COLOR.findall(html)} - known - set(_COLOR.findall(declared_new)))
        add("token_consistency", len(stray) <= 3, f"{len(stray)} colours not in the project's tokens or new_tokens: {stray[:8]}",
            "colours come from existing tokens or declared new tokens", blocking=False, warn=True)
    if previous is not None:
        dropped = [d for d in previous.output.locked_decisions if d not in out.locked_decisions]
        add("locked_decisions_kept", not dropped, f"locked decisions dropped: {dropped}", "all locked decisions carried over")
        if out.change_level in (ChangeLevel.POLISH, ChangeLevel.COMPONENT):
            before = {c.name: c.model_dump_json() for c in previous.output.components}
            after = {c.name: c.model_dump_json() for c in out.components}
            regions = " ".join(out.changed_regions).lower()
            touched = [n for n in set(before) | set(after) if before.get(n) != after.get(n) and n.lower() not in regions]
            add("scope_respected", not touched, f"{out.change_level.value} change also altered: {sorted(touched)}",
                "only the requested regions changed", blocking=False, warn=True)
    return checks, issues


def run_design(contract: TaskContract, agent: AgentManifest, home: Path, llm: LLMService,
               render: bool = True) -> DispatchOutcome:
    from .render import render_html
    t0 = time.monotonic()
    key = contract.task_id.split(":")[-1]
    ws = Path(contract.workspace) if contract.workspace else None
    inv = scan_ui(ws if ws and ws.is_dir() else None)
    rows = classify(load_catalog(), project_stacks(inv.frameworks, inv.dependencies), inv.dependencies)
    previous = current_version(home, contract.run_id, key)
    feedback = _feedback(contract) if previous is not None or contract.previous_attempts else ""
    fix_notes: list[str] = []
    out: DesignerOutput | None = None
    checks: list[PreviewCheck] = []
    issues: list[ValidationIssue] = []
    shots: dict[int, bytes] = {}
    regenerations = 0
    import os
    max_regen = 0 if os.environ.get("POA_SERVERLESS") == "1" else MAX_REGENERATIONS   # hosted: one model call per step;
    for attempt in range(max_regen + 1):                                                # failed checks retry next step
        out = llm.call(run_id=contract.run_id, role="designer",
                       purpose=f"design {key}" + (f" iteration from v{previous.version}" if previous else "")
                       + (f" (fix {attempt})" if attempt else ""),
                       system=DESIGNER_SYSTEM, user=build_prompt(contract, inv, catalog_prompt(rows), previous, feedback, fix_notes),
                       output=DesignerOutput)
        checks, issues = static_checks(out, inv, rows, previous)
        if render and not any(c.blocking and c.status == "FAIL" for c in checks):
            r = render_html(out.preview_html, [s.name for s in out.states] or list(REQUIRED_STATES))
            checks += [c for c in r.checks if c.name != "states_present" or c.status != "NOT_TESTED"]
            shots = r.screenshots
        failing = [c for c in checks if c.blocking and c.status == "FAIL"]
        if not failing or attempt == max_regen:
            break
        regenerations += 1
        fix_notes = [f"{c.name}: {c.detail}" for c in failing]
    assert out is not None
    execution_id = f"EX-{uuid.uuid4().hex[:8]}"
    d = design_dir(home, contract.run_id, key) / execution_id
    d.mkdir(parents=True, exist_ok=True)
    (d / "index.html").write_text(out.preview_html, encoding="utf-8")
    shot_paths = {}
    for w, png in shots.items():
        (d / f"{w}.png").write_bytes(png)
        shot_paths[str(w)] = str((d / f"{w}.png").relative_to(home)).replace("\\", "/")
    spec = out.model_dump(mode="json", exclude={"preview_html"})
    failing = [c for c in checks if c.blocking and c.status == "FAIL"]
    dv = DesignVersion(run_id=contract.run_id, task_key=key, version=0, parent_version=previous.version if previous else None,
                       contract_version=contract.version, feedback=feedback, output=out, preview_sha256=_sha(out.preview_html),
                       spec_sha256=_sha(json.dumps(spec, sort_keys=True)), checks=checks, issues=issues,
                       regenerations=regenerations, status="CHECKS_FAILED" if failing else "IN_REVIEW",
                       created_at=time.strftime("%Y-%m-%dT%H:%M:%S%z"), screenshots=shot_paths)
    result = AgentResult(
        task_id=contract.task_id, contract_version=contract.version, agent_id=agent.id, agent_version=agent.version,
        execution_id=execution_id, status=ResultStatus.PARTIAL_SUCCESS if failing else ResultStatus.SUCCESS,
        summary=f"Design ({out.change_level.value.lower()}): {out.summary.objective}"[:500],
        detailed_result="\n".join([*out.summary.major_changes, *out.changes_from_previous])[:4000],
        artifacts=[ArtifactRef(path=str((d / "index.html").relative_to(home)).replace("\\", "/"), kind="report",
                               description="interactive design preview (simulated data)", sha256=dv.preview_sha256)],
        evidence=[EvidenceItem(kind="design_version", description="design spec, preview and checks", content=dv.model_dump_json()),
                  *[EvidenceItem(kind="note", description=f"check {c.name}", content=f"{c.status}: {c.detail}") for c in checks]],
        issues=[i.message for i in issues if i.severity != Severity.INFO] + [f"{c.name}: {c.detail}" for c in failing],
        assumptions=out.limitations, recommendations=[i.message for i in issues if i.code == "NEW_DEPENDENCY"],
        duration_seconds=round(time.monotonic() - t0, 2),
        failure_category="EXECUTION" if failing else "")
    (inbox(home, contract.run_id) / f"{key}.result.json").write_text(result.model_dump_json(indent=1), encoding="utf-8")
    return DispatchOutcome(True, f"design produced ({len(checks)} checks, {len(failing)} blocking failure(s), "
                                 f"{regenerations} regeneration(s))")
