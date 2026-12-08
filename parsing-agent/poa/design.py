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

KIT_PATH = Path(__file__).resolve().parent / "static" / "preview-kit.css"
STANDARDS = {
    "modern-saas": """Design standard: MODERN SAAS (the quality bar of Lovable / shadcn-ui / Linear / Vercel dashboards).
- Look: calm neutral surfaces (white cards on a very light slate page), ONE accent colour for primary actions and
  selection, semantic colours only for status. Rounded-xl cards with a 1px soft border and a barely-there shadow.
  Generous whitespace on an 8 px grid. Inter/system font; clear hierarchy: page title (bold, tight tracking) +
  one-line muted description; section titles semibold; body 14 px; muted secondary text. Line icons (inline SVG,
  lucide style: 24x24 viewBox, stroke 2, round caps) next to nav items, buttons and empty states.
- Structure like a real product, not a demo form: an app shell (sidebar with brand + nav, or a top bar) when the
  feature lives in an app; a page header with title, description and the primary action on the right; content in
  cards; forms in a card with a header, a 2-column field grid on desktop, help text under fields, and a footer
  with Cancel (outline) + primary action; tables with a toolbar (search with icon, filters, count) inside a
  bordered card, status as soft badges, row actions as ghost icon buttons; dashboards with 3–4 stat cards on top.
- Choices among a few options use segmented controls or option cards with a short description, not a bare
  <select>. Dates show a hint of the rule (e.g. "Working days only"). Show computed consequences inline (e.g.
  "Duration: 2.5 days · Balance after: 7.5 days") and validation inline under the field.
- Never: unstyled browser controls, full-width saturated colour bars, a small form floating in a huge empty page,
  heavy borders, gradients on body text, Times/Arial, placeholder lorem ipsum, centred everything.
- Use the PREVIEW KIT classes below (POA loads the kit into the preview first). Your <style> may ONLY contain brand
  token overrides in :root and layout for classes you invent for this page (e.g. .leave-filters). POA DROPS any rule
  that restyles a kit component (.card, .btn, .nav-item, .sidebar, .table, .badge, .input, bare table/td/button/
  input/h1/body selectors …), so compose with the kit instead of overriding it. Filters go in a .toolbar row
  (search + selects side by side), not stacked full-width. Classes: layout app-shell, sidebar (.brand, .nav-item[aria-current=page]), topbar, page, page-narrow,
  page-header (.description), breadcrumb, stack(-sm/-lg), row(.between/.end), grid cols-2/3/4 span-2, separator,
  spacer; card, card-header, card-title, card-description, card-content, card-footer, card.interactive, stat
  (.stat-label/.stat-value/.stat-delta); btn, btn-secondary, btn-outline, btn-ghost, btn-destructive, btn-link,
  btn-sm/-lg/-icon/-block; field, label (.req), hint, error-text, input/select/textarea (plain elements are styled
  too), check, segmented, option-cards/option-card[aria-checked], form-grid (.full); badge (-primary/-success/
  -warning/-destructive/-outline), dot, alert (-info/-success/-warning/-destructive, .alert-title), toast, progress,
  skeleton, spinner, empty-state (.empty-icon), avatar, kbd; table-wrap, table (.num), toolbar (.search), list,
  list-item, description-list, tabs [role=tab][aria-selected], steps/step(.active/.done)/.step-num; dialog
  (.dialog-header/-content/-footer); text-xs…text-3xl, font-medium/semibold/bold, muted, text-primary/-success/
  -destructive, truncate, tabular, w-full, mt-1/2/4/6, sr-only, hidden-mobile. Tokens: hsl(var(--primary)),
  --background, --foreground, --muted(-foreground), --border, --radius… (shadcn-ui names).
- If the project has its own UI, keep its brand (map its colours onto --primary etc. by overriding the tokens in
  your <style>) while meeting this quality bar.

Reference (the expected level of polish; adapt, do not copy):
<div class="app-shell"><aside class="sidebar"><div class="brand"><span class="avatar">HR</span>People</div>
  <a class="nav-item" aria-current="page" href="#"><svg class="icon" viewBox="0 0 24 24"><path d="M8 2v4M16 2v4"/><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M3 10h18"/></svg>Leave</a></aside>
<main><div class="page page-narrow"><div class="page-header"><div><div class="breadcrumb">Leave <span>/</span> New request</div>
  <h1>Request leave</h1><p class="description">Your manager is notified as soon as you submit.</p></div></div>
  <form class="card" data-preview-state="default"><div class="card-header"><h2 class="card-title">Details</h2>
  <p class="card-description">Balance: <strong class="tabular">10.0 days</strong> available</p></div>
  <div class="card-content form-grid"><div class="field full"><span class="label">Leave type</span>
  <div class="option-cards" role="radiogroup">…</div></div>
  <div class="field"><label class="label" for="s">Start date</label><input id="s" type="date"><span class="hint">Working days only</span></div>…
  <div class="full alert alert-info">…Duration: <strong>2.5 days</strong> · Balance after: <strong>7.5 days</strong></div></div>
  <div class="card-footer"><button type="button" class="btn btn-outline">Cancel</button><button class="btn">Submit request</button></div></form>
</div></main></div>""",
    "project": """Design standard: PROJECT. Follow the existing product's own design language exactly; do not modernise
it beyond what the requirement or feedback asks. Write all CSS yourself from the project's tokens.""",
}
CHROME = ("<!--poa-chrome:start--><div role=\"note\" style=\"position:fixed;left:12px;bottom:12px;z-index:2147483647;"
          "pointer-events:none;font:600 11px/1 system-ui,sans-serif;letter-spacing:.02em;color:#fff;background:rgba(15,23,42,.78);"
          "padding:6px 10px;border-radius:999px\">Preview \u00b7 simulated data</div><script>(function(){"
          "function show(s){var els=document.querySelectorAll('[data-preview-state]');if(!els.length)return;"
          "var has=Array.prototype.some.call(els,function(e){return e.getAttribute('data-preview-state')===s});if(!has)return;"
          "els.forEach(function(e){e.hidden=e.getAttribute('data-preview-state')!==s})}"
          "addEventListener('message',function(e){if(e.data&&e.data.type==='poa:state')show(String(e.data.state))});"
          "if(document.readyState!=='loading')show('default');else document.addEventListener('DOMContentLoaded',function(){show('default')});"
          "})();</script><!--poa-chrome:end-->")
_INJECTED = re.compile(r"<!--poa-(kit|chrome):start-->.*?<!--poa-\1:end-->|<!--poa-protected:[^>]*-->", re.S)


# Components the design standard owns. A designer rule that restyles them (e.g. `.card {…}`, `.nav-item.active {…}`,
# `table {…}`) is dropped so the standard stays intact; page-specific classes and :root token overrides are kept.
_KIT_CLASS = re.compile(r"^(?:[a-z][\w-]*)?\.(?:app-shell|icon|search|tab|sidebar|nav-item|topbar|page|page-header|page-narrow|breadcrumb|card(?:-[a-z]+)?|stat|"
                        r"btn(?:-[a-z]+)?|field|label|hint|error-text|input|select|textarea|check|segmented|option-cards?|"
                        r"form-grid|badge(?:-[a-z]+)?|alert(?:-[a-z]+)?|toast|progress|skeleton|empty-state|avatar|"
                        r"table(?:-wrap)?|toolbar|list(?:-item)?|tabs|steps?|dialog(?:-[a-z]+)?)(?![\w-])")
# element-only selectors (no class or id), e.g. `table`, `thead tr`, `button:hover`, `aside nav a`: page-specific
# styling must hang off the designer's own classes, never restyle elements globally
_BARE_ELEMENT = re.compile(r"^(?:(?:[a-z][a-z0-9]*|\*)(?:\[[^\]]*\])?(?::{1,2}[\w-]+(?:\([^)]*\))?)*\s*[>+~]?\s*)+$")


def _owned(selector_list: str) -> bool:
    sels = [s.strip() for s in selector_list.split(",") if s.strip()]
    return bool(sels) and all(_KIT_CLASS.match(s) or _BARE_ELEMENT.match(s) for s in sels)


def _filter_rules(css: str, dropped: list[str]) -> str:
    out, i, n = [], 0, len(css)
    while i < n:
        j = css.find("{", i)
        if j < 0:
            out.append(css[i:])
            break
        depth, k = 1, j + 1
        while k < n and depth:
            depth += {"{": 1, "}": -1}.get(css[k], 0)
            k += 1
        head, body = css[i:j], css[j + 1:k - 1]
        sel = re.sub(r"/\*.*?\*/", "", head, flags=re.S).strip()
        if sel.startswith("@media") or sel.startswith("@supports") or sel.startswith("@container"):
            out.append(head + "{" + _filter_rules(body, dropped) + "}")
        elif not sel.startswith("@") and _owned(sel):
            dropped.append(sel.split(",")[0].strip()[:40])
        elif re.fullmatch(r"(?::root|html|\.dark|\[data-theme[^\]]*\])(?:\s*,\s*(?::root|html|\.dark|\[data-theme[^\]]*\]))*", sel):
            fixed: list[str] = []
            out.append(head + "{" + _normalise_tokens(body, fixed) + "}")
            dropped.extend(f"token {f}" for f in fixed if f.endswith("dropped"))
        else:
            out.append(css[i:k])
        i = k
    return "".join(out)


KIT_COLOR_TOKENS = {"background", "foreground", "card", "card-foreground", "popover", "popover-foreground", "primary",
                    "primary-foreground", "secondary", "secondary-foreground", "muted", "muted-foreground", "accent",
                    "accent-foreground", "destructive", "destructive-foreground", "success", "success-foreground",
                    "warning", "warning-foreground", "border", "input", "ring", "surface"}


def _hsl_triplet(value: str) -> str | None:
    """Any colour notation -> "H S% L%" (the kit's shadcn-style token format); None if it is not a colour.
    Bare "R G B" triplets (Tailwind convention) are read as RGB, not HSL."""
    import colorsys
    v = value.strip().lower()
    m = re.fullmatch(r"(?:hsla?\()?\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%\s*(?:[,/][^)]*)?\)?", v)
    if m:
        return f"{float(m.group(1)):g} {float(m.group(2)):g}% {float(m.group(3)):g}%"
    rgb = None
    m = re.fullmatch(r"#([0-9a-f]{3}|[0-9a-f]{6})", v)
    if m:
        h = m.group(1) if len(m.group(1)) == 6 else "".join(c * 2 for c in m.group(1))
        rgb = tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))
    m = m or None
    if rgb is None:
        m = re.fullmatch(r"(?:rgba?\()?\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*(?:[,/][^)]*)?\)?", v)
        if m:
            rgb = tuple(min(255, int(x)) for x in m.groups())
    if rgb is None:
        return None
    hh, ll, ss = colorsys.rgb_to_hls(*(c / 255 for c in rgb))
    return f"{round(hh * 360)} {round(ss * 100)}% {round(ll * 100)}%"


def _normalise_tokens(body: str, fixed: list[str]) -> str:
    def decl(m):
        name, value = m.group(1), m.group(2)
        if name[2:] not in KIT_COLOR_TOKENS:
            return m.group(0)
        trip = _hsl_triplet(value)
        if trip is None:
            fixed.append(f"{name} dropped")
            return ""
        if trip != value.strip():
            fixed.append(f"{name} -> {trip}")
        return f"{name}: {trip};"
    return re.sub(r"(--[\w-]+)\s*:\s*([^;}]+);?", decl, body)


def protect_standard(html: str) -> tuple[str, list[str]]:
    """Drop the designer's rules that restyle components owned by the design standard (deterministic)."""
    dropped: list[str] = []

    def fix(m):
        return m.group(1) + _filter_rules(m.group(2), dropped) + m.group(3)
    html = re.sub(r"(<style(?![^>]*poa-preview-kit)[^>]*>)(.*?)(</style>)", fix, html, flags=re.S | re.I)
    return html, dropped


def kit_css() -> str:
    return KIT_PATH.read_text(encoding="utf-8")


def strip_injected(html: str) -> str:
    return _INJECTED.sub("", html)


def compose_preview(html: str, standard: str) -> str:
    """What the user sees and approves: the designer's markup + POA's preview kit (for the standard) + POA's chrome
    (simulated-data label and the state switch the dashboard drives with postMessage). Deterministic."""
    earlier = re.search(r"<!--poa-protected:[^>]*-->", html)          # composing twice must give the same page
    html = strip_injected(html)
    dropped: list[str] = []
    if standard and standard != "project":
        html, dropped = protect_standard(html)
    marker = (f"<!--poa-protected:{len(dropped)}:{' '.join(sorted(set(dropped)))[:600]}-->" if dropped
              else earlier.group(0) if earlier else "")
    if not re.search(r"data-preview-state\s*=\s*[\"']default[\"']", html):
        # deterministic repair instead of another model call: the page's <main> is the default state
        html = re.sub(r"<main\b", '<main data-preview-state="default"', html, count=1, flags=re.I)
    if standard and standard != "project":
        kit = f"<!--poa-kit:start--><style id=\"poa-preview-kit\">{kit_css()}</style><!--poa-kit:end-->"
        m = re.search(r"<head[^>]*>", html, re.I) or re.search(r"<html[^>]*>", html, re.I)
        html = html[:m.end()] + kit + html[m.end():] if m else kit + html
    i = html.lower().rfind("</body>")
    return html[:i] + marker + CHROME + html[i:] if i >= 0 else html + marker + CHROME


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
- Follow <design_standard>. Where the project has its own UI, carry its brand via tokens (copy the relevant CSS
  custom properties from <existing_ui>); list any token you introduce in `new_tokens`.
- Realistic, clearly fictional SIMULATED data (plausible names, dates, numbers). Never present mock data as real.
  POA adds the "Preview · simulated data" label and the state switcher itself: do NOT build a banner or switcher.
- Never use document.write / innerHTML with untrusted text; build sample rows with DOM APIs or write them in HTML.
- Interactive where it helps understanding: tabs switch, filters filter the sample rows, modals open and close,
  forms validate inline, buttons give feedback, multi-step flows advance, computed values update.
- Every state in `states` must exist as an element with data-preview-state="<name>" (POA shows one at a time; the
  first is "default"). Each state is a complete, designed screen region (e.g. the empty state has an icon, a
  title, a helpful sentence and a primary action), not a single line of text.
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
                 feedback: str, fix_notes: list[str], standard: str = "modern-saas") -> str:
    parts = [f"<design_task>\n{_context(contract)}\n</design_task>",
             f"<design_standard name=\"{standard}\">\n{STANDARDS.get(standard, STANDARDS['modern-saas'])}\n</design_standard>",
             f"<existing_ui>\n{inventory_brief(inv)}\n</existing_ui>",
             f"<design_resources>\n{resources}\n</design_resources>"]
    if previous is not None:
        prev = previous.output.model_dump(mode="json")
        prev["preview_html"] = strip_injected(prev["preview_html"])      # the designer's own markup, without POA's kit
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
    add("simulated_data_label", "poa-chrome:start" in html or bool(re.search(r"simulated", html, re.I)),
        "missing the simulated-data label", "simulated-data label present")
    prot = re.search(r"<!--poa-protected:(\d+):([^>]*)-->", html)
    if prot:
        add("standard_protected", False, f"ignored {prot.group(1)} rule(s) that restyled the standard's components: {prot.group(2)[:200]}",
            "", blocking=False, warn=True)
    if "poa-preview-kit" in html:
        own = strip_injected(html)
        used = {c for c in ("card", "btn", "page-header", "field", "badge", "table", "app-shell", "page", "stack", "form-grid")
                if re.search(rf'class="[^"]*\b{c}\b', own)}
        add("design_standard", len(used) >= 3, f"barely uses the preview kit (only {sorted(used)}): the page will not meet the standard",
            f"built on the design standard's components ({len(used)} kinds)", blocking=False, warn=True)
    declared = {s.name for s in out.states}
    in_html = set(re.findall(r"data-preview-state\s*=\s*[\"']([^\"']+)", html))
    add("default_state", "default" in in_html, "no data-preview-state=\"default\" (and no <main> to mark)",
        "default state present")
    missing = sorted(declared - in_html - {"default"})
    add("states_built", not missing, f"described but not built in the preview: {missing} (ask for them if you need to see them)",
        f"{len(in_html)} state(s) reachable: {sorted(in_html)}", blocking=False, warn=True)
    dw = re.findall(r"document\.write(?:ln)?\s*\(", strip_injected(html))
    add("no_document_write", not dw, "uses document.write (breaks parsing and the sandbox); build DOM nodes instead",
        "no document.write")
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
    standard = agent.adapter.config.get("standard", "modern-saas")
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
                       system=DESIGNER_SYSTEM,
                       user=build_prompt(contract, inv, catalog_prompt(rows), previous, feedback, fix_notes, standard),
                       output=DesignerOutput)
        out = out.model_copy(update={"preview_html": compose_preview(out.preview_html, standard)})   # what the user sees
        checks, issues = static_checks(out, inv, rows, previous)
        if render and not any(c.blocking and c.status == "FAIL" for c in checks):
            r = render_html(out.preview_html, list(REQUIRED_STATES))         # other states: static warning only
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
                       created_at=time.strftime("%Y-%m-%dT%H:%M:%S%z"), screenshots=shot_paths, standard=standard)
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
