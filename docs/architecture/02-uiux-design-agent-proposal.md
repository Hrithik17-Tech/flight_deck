# UI Audit + UI/UX Design Agent — Analysis and Architecture Proposal

| | |
|---|---|
| Status | **APPROVED — in implementation.** P2 (UI fixes) and P3 (agent, routing, policy, resource catalog) done; see §11 |
| Date | 2026-11-26 (rev 2: owner added design research resources, library selection rule and Playwright testing, §5.10) |
| Source requirement | "UI/UX Design Agent, UI quality improvement & requirement-driven preview system" (referred to below as **UX** with section numbers) |
| Scope | UX §22 "First action": repository analysis, UI audit, current UI architecture, design-agent, preview, iteration, approval, handoff and verification architecture, roadmap, risks, acceptance criteria |
| Method | The code was read (`poa/static/*`, `poa/server.py`, `poa/pipeline.py`, `poa/execution.py`, `poa/planning/*`, `poa/contracts/*`, `poa/intel/scanner.py`, `agents/*`, `config/*`). The dashboard was then run against the 4 real runs in `.poa/poa.db` and driven in headless Chrome over the DevTools protocol at 1440 px and 390 px. That pass covered 19 routes and looked at console errors, horizontal overflow, focus styles and keyboard reachability. It also screenshotted the pages and tested specific interactions. Test suite: **45 passed**. |

---

## 1. What exists today (findings that shape the design)

| Area | Finding | Consequence for the design agent |
|---|---|---|
| "Parsing Agent" | POA itself: `Pipeline` in `poa/pipeline.py` is a stage machine `INTAKE_DONE → (Gate A) → REQUIREMENTS_ACCEPTED → GAP_ANALYSED → (Gate B) → PLAN_APPROVED → CONTRACTS_ISSUED → EXECUTING → COMPLETED`. | The design phase must be a part of this run, not a side workflow. |
| Reasoning roles | `analyst`, `planner`, `vision` and `verifier` are LLM roles in `config/models.toml`. They are not registry agents. | The design agent needs a new **`designer` role** for its model calls. |
| Agent registry | TOML manifests in `agents/`, validated as `AgentManifest`. `route()` matches on task type and capability tags, scores by reliability, cost, latency and tech, and always ranks real agents above `test_only` stand-ins. Adding an agent never changes orchestration code. | The design agent is **registered as a manifest** (`agents/uiux-design.toml`) and routed like any other agent. |
| Agents that actually exist | Only `llm-standin` (enabled) and `claude-standin` (disabled), both `capabilities = ["*"]`. Frontend, backend and Mochi agents are `.example` templates for other teams. | No Frontend Implementation, Testing or Backend agent exists to duplicate. UI work routes to whichever registered agent covers `UI_DEVELOPMENT`, which today is the stand-in. **Verification is POA's built-in independent verifier** (`poa/verify.py`, L1–L4), not an agent, and it must stay independent of the designer. |
| Dispatch | Adapters: `handoff`, `http`, `mcp` and `llm` (in-process). Contracts are immutable and versioned. Results arrive as `AgentResult` in the run inbox. | A design agent can be in-process (default) **or** external (http/mcp) using the same contract. |
| Task DAG | A task is promoted to `READY` only when **every dependency is `VERIFIED`** (`_promote_ready`). Downstream contracts get `upstream_results`. | This gives "no implementation before approval" for free: a `UI_DESIGN` task upstream of the `UI_DEVELOPMENT` tasks reaches `VERIFIED` only when a human approves a design version. |
| Human gates | Gate A (clarification) and Gate B (plan) are run-level. For tasks there is already a human path: `VERIFICATION_PENDING` + `NOT_VERIFIABLE` → "Mark verified" (`accept_task`). | Design review reuses this pattern as a proper per-task review state (§5.5). |
| Retry with feedback | `FAILED → RETRYING → DISPATCHED`. Earlier feedback goes into `contract.previous_attempts`. Capped by `RetryPolicy.max_attempts = 3`. | Design iterations reuse the re-dispatch mechanism, but **must not** count as failures or use up the retry budget (§5.5). |
| Persistence | `store.put(rid, kind, obj)` keeps every version of every artifact. Decisions are records with actor and reason. `KnowledgeStore` gates by provenance (only USER_CONFIRMED or verified knowledge counts as fact). | Design versions, feedback, approvals and learned design decisions all fit the existing store without new tables. |
| Requirement model | `RequirementType.UI` already exists; `TaskType.UI_DEVELOPMENT` exists. Enums are "add only, never rename". | UI impact can be detected **deterministically** (§4). New enum values are additions only. |
| Project intelligence | `scan_project` counts HTML/CSS/SCSS files and detects React/Angular/Vue/Next/Vite from `package.json`. It extracts **no** UI facts: no design tokens, colours, fonts, components, pages or UI libraries. HTML/CSS are not in `SOURCE_LANGS`, so they produce no symbols. | A deterministic **UI inventory** extractor is needed (§5.3). This is the largest new piece. |
| Demo target | `samples/demo-hr-portal` is backend-only (FastAPI + SQL); it has no UI. | The demo needs either a small UI added to the sample, or the POA dashboard itself as the "existing project". **Decision needed (D-U3).** |
| Frontend stack (POA dashboard) | Dependency-free vanilla JS SPA (`app.js`, 513 lines, string templates + `esc()`), one CSS file (161 lines) with CSS custom-property tokens and light/dark themes, served by FastAPI `StaticFiles`. Hand-rolled SVG charts. No build step. | No framework is needed. The preview workspace is built in the same style, and previews are self-contained HTML served by the same FastAPI app, sandboxed (§5.4). |
| Tooling on this machine | Chrome, Edge and Node 20 are installed but are **not** project dependencies. | Rendered checks (screenshots, console errors, overflow) are an **optional** capability that degrades to "NOT_TESTED" and is never faked. |

---

## 2. Current UI architecture (POA dashboard)

```
index.html ── sidebar nav (hash links) + <main id="app"> + #tooltip + #toast
app.js
  router: regex on location.hash → page function → $("#app").innerHTML = template
  pages: overview · runs · run detail (9 tabs) · agents · failures · knowledge · usage · new run · login
  run detail: page-head · stepper · decisionPanel (Gate A / Gate B / blocked / manual verify / change form) · tabs
  autoRefresh: setInterval(4–8 s) re-renders the WHOLE page unless an input has focus
  charts: hbars / columns SVG + table toggle;  dag(): SVG task graph
app.css
  tokens: --bg --surface --surface-2 --border --text --text-2 --muted --accent --good/--warning/--serious/--critical(+ -ink)
  components: .card .grid(.kpis/.two) .badge .tag button(.primary/.danger/.ghost) .tabs .callout .stepper details .kv .chart .dag .progress
  one breakpoint: 860 px
```

**Design-system verdict.** A sound small design system already exists:
- semantic colour tokens with a dark theme;
- a status vocabulary in which every badge pairs an icon with its label, so colour is never the only signal;
- consistent cards, badges and tables.

It should be **extended, not replaced**. What it lacks:
- spacing and typography scales (pixel values are scattered: 4/6/8/10/12/13/14/16/18/24/28);
- focus styles;
- a modal or dialog component (the app uses `window.prompt()`);
- a loading state;
- a second breakpoint (tablet);
- a reusable empty/error state component.

---

## 3. UI audit (prioritized)

Severity: **P0** broken / blocks use · **P1** misleading or significantly hinders · **P2** quality and consistency · **P3** polish.
"Verified" means reproduced in the browser during this analysis; "Code" means found by reading the code.

### 3.1 Errors and defects

| # | Sev | Issue | Evidence | Root cause | Scope | Fix (shared, not per page) |
|---|---|---|---|---|---|---|
| U1 | **P0** | **Horizontal overflow on phones on 15 of 19 routes.** The page is 730–1020 px wide at a 390 px viewport. Nav items ("Model usage", "+ New run") and the right half of every page sit off-screen. | Verified (CDP probe: `scrollWidth 730–1020 / 390`) | `.shell { grid-template-columns: 1fr }` in the mobile media query. `1fr` = `minmax(auto, 1fr)`, so `<main>` grows to the min-content width of its widest child (tables, `white-space: nowrap` cells, the DAG's `min-width` SVG, KPI grid). | Systemic, one rule | `.shell { grid-template-columns: 220px minmax(0,1fr) }`, mobile `minmax(0,1fr)`, `main { min-width: 0 }`. Mobile nav becomes horizontally scrollable or a menu. |
| U2 | **P0** | **Auto-refresh collapses whatever the user expanded.** Open a task, requirement or gap finding and it closes 4 s later. It also drops text selection and scroll context. This happens even on finished runs, where nothing can change. | Verified (`details.open` true → false after 5.5 s) | `autoRefresh` re-renders the whole page with `innerHTML`. It only skips when an `input/textarea/select` has focus. | Systemic (every page) | Keep the open/closed state of `<details>` (by key) across renders. Stop polling terminal runs (`COMPLETED`, `CANCELLED`, …). Re-render only when the run's `updated_at` changed. |
| U3 | **P1** | **The "Tasks verified 5 / 22" tile and "Completed. Every task was independently verified" contradict each other** on the same page. The overview shows "16 / 57". | Verified (screenshot) | Superseded and cancelled tasks count in the denominator (`metrics.run_summary`, `metrics.overview`). | Metrics + 3 pages | The denominator becomes *active* tasks (excluding SUPERSEDED/CANCELLED/REJECTED). Show "17 superseded" as a sub-line. |
| U4 | **P1** | **Cancelled runs still report open failures**: "8 open" on both cancelled runs, which inflates "Open failures 16" on the overview. | Verified (screenshot) | `cancel_run` does not close the failure records of cancelled tasks. | Backend | On cancel, version the failure records to status `CLOSED_BY_CANCEL` (add to vocabulary), or exclude cancelled runs from "open". |
| U5 | **P1** | **The stepper on a cancelled run shows "1 Intake" as the current step**, with no step done. | Verified | `CANCELLED` is missing from `STAGE_INDEX` and falls back to 0. | Run page | Freeze the stepper at the last reached stage and add a "Cancelled at …" marker. |
| U6 | **P1** | **The Tasks tab mixes history with current work.** 17 superseded tasks are listed before the 5 that matter. Superseded tasks show two contradictory badges ("Superseded" + "✓ Verified"). | Verified (screenshot) | Flat list. The verification badge is shown regardless of task state. | Run page | Group into "Current" and "History (superseded/cancelled)", with history collapsed. Hide the verification badge for superseded tasks, or label it "was verified". |
| U7 | **P1** | **Decisions are mislabelled.** A reassignment is recorded and shown as "**approved** task:T-17". | Verified (screenshot) | `DecisionKind` has no `REASSIGNED`, `RETRIED`, `CANCELLED`, so actions fall back to `APPROVED`. | Contract + UI | Add the kinds (additive enum change) and render them with the matching verb. |
| U8 | **P1** | **Security: the tooltip decodes escaped text back into HTML.** `hbars()`/`columns()` put `esc(label)` inside `data-tip`. The browser un-escapes the attribute, and the tooltip assigns it with `innerHTML`, so a label such as an agent id, model name or call purpose containing markup would run. | Code | One level of escaping where two are needed (`dag()` already escapes twice, correctly). | 2 chart helpers | Build tooltips from structured data (`textContent`), or escape twice like `dag()`. |
| U9 | **P1** | **Decisions are made in `window.prompt()`**: cancel run, retry/cancel/reassign task. Reassign asks the user to *type an agent id* with no list. The prompt is unstyled, not themable and easy to dismiss by accident. | Code | No dialog component. | 5 actions | A `<dialog>` component (native, accessible). Reassign becomes a select of eligible agents (the router already computes `candidates`). |
| U10 | **P1** | **No visible keyboard focus anywhere.** Clickable table rows can't be reached by keyboard (`tabIndex -1`). Tabs lack `aria-selected` / `aria-controls`. Focus is never moved to `<main>` on navigation. | Verified (no `:focus` rules in any stylesheet; row tabIndex −1) | — | Systemic | `:focus-visible` ring token. Rows get a real `<a>` in the first cell. ARIA tab pattern. Focus `#app` after route change. Add a skip link. |
| U11 | **P2** | **Tab state isn't in the URL.** Clicking a tab doesn't change the hash, so Back, reload and sharing a link lose it. The last tab is stored *globally*, so the next run opens on whatever tab was used last. | Verified (hash unchanged after click) | `store.set("poa-tab")` instead of updating the hash. The route already supports `/runs/{id}/{tab}`. | Run page | The tab click sets `location.hash`. Default to Summary, or to the decision-relevant tab when a decision is pending. |
| U12 | **P2** | **Form fields are labelled only by placeholder**: approve reason, reject feedback, "proceed anyway" reason, change text. | Verified (`change-text` unlabeled) + Code | — | Decision panel | Visible labels. |
| U13 | **P2** | **The Gate B panel puts Approve and Reject in one row**, with the reject-feedback input between the buttons. The primary and destructive paths are visually tangled. | Code + screenshot | — | Decision panel | Two clear zones: "Approve (optional note)" and "Request changes (feedback required)". |
| U14 | **P2** | **No loading state.** On navigation or tab switch the old page stays until the fetch returns. The only "Loading…" is the boot text. | Code | — | Router | A skeleton/progress bar on route change, and a busy state on action buttons (only "New run" has one). |
| U15 | **P2** | **Error and 404 states are bare.** "Could not load this page. run not found" has no heading and no way back. "Page not found" has no `h1`. | Verified | — | Router | A shared error-state component with heading, message, retry and back. |
| U16 | **P2** | **The Summary page's Decisions list is unbounded** (20+ near-identical reassignment lines push content below the fold). | Verified (screenshot) | — | Run page | Show the last 5 with "show all" in the Activity log. |
| U17 | **P2** | **Reading the run page takes effort.** The Business-understanding card renders the long `document_summary` as a grey wall of text. KPI tiles repeat the run header. The 8 overview tiles wrap 6 + 2 and leave a ragged gap. | Screenshot | — | Overview, Summary | Clamp the summary with "more". Use a 4-up / 8-up tile grid. Drop duplicated tiles. |
| U18 | **P2** | **The Cost tab's calls table is cramped** in a half-width column (scrolls horizontally at 1440 px). | Verified | `.grid.two` used for a wide table | Run page | Full-width table under the chart. |
| U19 | **P3** | The "Theme" button doesn't show the current theme (no `aria-pressed`, no icon). "Acting as" takes a full row on mobile. The spacing and type scale isn't tokenized. `segCache` is never invalidated after a requirement change adds sources. | Code | — | Shell | Token additions, theme icon, move "acting as" into a compact menu. |

**Console:** no JavaScript exceptions on any route at either width. The only console error is the expected 404 for a non-existent run id, which is still worth a friendly message (U15).

### 3.2 What is already good (keep it)

- Every status badge pairs an icon with its label, so colour is never the only signal.
- Charts have table views.
- Light and dark themes come from tokens.
- All dynamic text goes through `esc()` (apart from U8).
- Decision panels live where the decision is needed.
- Actions are traced to an actor.
- No framework, no build step: easy for other teams to change.

---

## 4. Proposed UI improvements (Phase 2 scope)

Ordered by value/effort. The rule is to fix the shared component once, never page by page.

1. **Layout and responsive (U1)**: `minmax(0,1fr)` columns, `min-width:0`, a tablet breakpoint at 1024 px, a scrollable mobile nav, tables keep horizontal scroll *inside* their card.
2. **Render stability (U2, U11, U14)**: keep `<details>` state across renders, put the tab in the URL, poll only active runs and only re-render on `updated_at` change, add a route-change progress indicator.
3. **Truthful status (U3–U7)**: active-task denominators, failures closed on cancel, cancelled stepper, current-vs-history grouping, correct decision verbs.
4. **Components added to `app.css`/`app.js`**: `dialog` (replaces `prompt()`), `empty-state`, `error-state`, `skeleton`, `:focus-visible` ring, `field` with visible label + help + error text, plus spacing tokens `--s-1…--s-6` and type tokens `--t-xs…--t-xl`.
5. **Accessibility (U10, U12)**: ARIA tabs, keyboard-reachable rows, skip link, focus management, labelled inputs.
6. **Security (U8)**: structured tooltips.
7. **Information hierarchy (U13, U16–U18)**: split approve/reject zones, bounded decision list, clamped summary, full-width wide tables.

No unrelated page redesign. Visual identity (colours, typography, density) stays as it is.

---

## 5. UI/UX Design Agent — architecture

### 5.1 Where it sits in the existing flow

```
sources → intake → Analyst (requirements; type UI already exists) → Gate A
        → project scan + gap  ──► NEW: UI inventory (deterministic) when UI impact is detected
        → Planner: solution + DAG ──► NEW rule: every UI_DEVELOPMENT task depends on a UI_DESIGN task
        → routing (registry) ──► UI_DESIGN routes to agents/uiux-design.toml
        → Gate B (plan approval: the plan now shows "design review will be required for R-002, R-004")
        → contracts → dispatch
             T-02 UI_DESIGN ─► Design agent → DesignPackage (spec + preview vN)
                               → deterministic preview checks → AWAITING_REVIEW
                               ⇄ human: request changes (vN+1) / compare / approve vN / reject
                               → VERIFIED (approval bound to vN + sha256)
             T-05 UI_DEVELOPMENT (depends on T-02) ─► READY only now
                               contract carries DesignHandoff(vN, sha256) → frontend agent
                               → POA verification L1–L4 + NEW design-compliance check
                               → mismatch needing a design decision ⇒ back to T-02 (new version, new approval)
        → report + learning (approved design decisions → knowledge, USER_CONFIRMED)
```

The run state machine is **unchanged**. Design happens *inside* `EXECUTING`, as a task, so it uses the existing dispatch, inbox, retry, cost cap, events, report and dashboard plumbing. Gate B still approves the plan; the design gate approves the look and flow of each feature.

### 5.2 Registry entry and capability manifest

`agents/uiux-design.toml` (adapted from UX §17 to `AgentManifest`):

```toml
id = "uiux-design"
name = "UI/UX Design Agent"
description = "Analyses UI requirements and the existing UI, generates sandboxed interactive previews, iterates on feedback and produces approved, implementation-ready design handoffs."
version = "0.1.0"
responsibilities = ["Existing UI analysis", "Design proposal + interactive preview", "Iteration on natural-language feedback",
                    "Design versioning and comparison", "Approved design handoff", "Design-compliance input to verification"]
capabilities = ["design.ui", "design.ux_workflow", "design.responsive", "design.preview", "design.iteration",
                "design.handoff", "design.system_analysis", "design.component_discovery"]
supported_task_types = ["UI_DESIGN"]          # new TaskType value (additive)
technologies = ["HTML", "CSS", "JavaScript"]
permissions = ["read_repo"]                   # never writes the project; writes only its design folder
execution_mode = "read_only"
reliability = 0.6
cost_tier = 2
latency_tier = 2

[adapter]
type = "design"                               # in-process adapter using the new `designer` model role
```

Because it is a manifest, another team can later register an external design agent (`http`/`mcp`) that returns the same `DesignPackage`. The router prefers it automatically by score. Nothing is hard-wired.

### 5.3 Existing-UI intelligence (UX §4–§5): deterministic first, model second

A new `poa/intel/ui_inventory.py`. It is read-only, follows the same evidence model as the scanner (`file:line@revision`), and produces a `UIInventory`:

| Extracted | How |
|---|---|
| Frontend framework + UI libraries | `package.json` deps (React/Vue/Angular/Svelte, MUI, Tailwind, Bootstrap, Chakra, antd, shadcn/radix, Headless UI), Razor/Blazor from `.cshtml/.razor`, plain HTML |
| Design tokens | CSS custom properties (`--x: value`) with their theme scope; Tailwind `theme.extend`; SCSS `$vars` |
| De-facto palette / type / spacing | Frequency of colour literals, `font-family`, `font-size`, `padding/margin/gap` values. This exposes inconsistency (e.g. 12 spacing values). |
| Breakpoints | `@media` widths |
| Components | React/Vue/Svelte component files + exported names + props; CSS component classes (`.card`, `.badge`, `.btn-*`); repeated HTML structures |
| Pages / routes / navigation | Router configs (react-router, Next `app/`/`pages/`, Vue router, hash-route tables like POA's), nav markup |
| Patterns | modal/dialog, table, filter bar, tabs, form, toast, chart, date picker: detected by name and role heuristics |

Optional **rendered** inventory, used only when the project config has `ui_url` (and optionally a start command): headless Chrome over CDP (the same technique used for this audit) captures screenshots at 1440/768/390, console errors and overflow. The `vision` role describes the screenshots. Without Chrome or `ui_url`, the inventory says "not rendered" explicitly.

The designer model receives the inventory and the evidence excerpts. For each component it returns a decision:

```
ComponentDecision { name, approach: REUSE | EXTEND | NEW | REDESIGN, existing: Evidence id | null,
                    current_behavior, proposed_behavior, modifications, impacted_pages, regression_risk }
```

The existing gap validator pattern is then applied:
- REUSE, EXTEND and REDESIGN must cite evidence that resolves;
- NEW is checked against the inventory for a likely duplicate, which gives a warning "similar component exists: `.card` at app.css:61";
- REDESIGN of a shared component is flagged as requiring explicit approval;
- a new UI library is rejected unless the spec includes a justification.

### 5.4 Preview generation and isolation (UX §6, §19)

**Output of one design iteration** (`DesignPackage`, stored as the versioned artifact `design:{task}`):

```
DesignPackage {
  requirement_keys, version, parent_version, change_level: POLISH | COMPONENT | WORKFLOW | REDESIGN,
  summary { objective, major_changes, key_decisions, user_workflow },
  personas_and_jobs, information_architecture, layout { regions, grid, breakpoints behaviour },
  components: [ComponentDecision], interactions, states: [default, loading, empty, error, success, …],
  tokens_used (must come from the inventory unless declared NEW), accessibility notes, responsive notes,
  limitations (what the preview cannot faithfully show), changes_from_previous, locked_decisions,
  preview_html (self-contained), preview_sha256
}
```

**Why self-contained HTML (not the project's real components) in v1.** It works for any target stack, needs no build of the target project, and is cheap to sandbox. The preview reuses the project's *real tokens and CSS*: the extracted custom properties and component CSS are inlined, so it looks like the product. It cannot run the project's actual React/Vue components. This is stated in every preview's limitations. Rendering real components in a sandbox build of the worktree is a later option (Phase 9, D-U4).

**Isolation.** No new framework is needed; the existing FastAPI app serves it.
- Served at `/preview/{run}/{task}/v{n}` with a strict CSP: `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; frame-ancestors 'self'`.
- Shown in `<iframe sandbox="allow-scripts">` with **no** `allow-same-origin`. The preview runs in an opaque origin: it cannot read POA cookies, call `/api/*` or reach any network (`connect-src 'none'`). It therefore **cannot touch production data**.
- All data is embedded mock data. A persistent banner inside the preview reads "Preview, simulated data, no backend". Deterministic checks require that banner.
- Files live in `.poa/designs/<run>/<task>/v<n>/` (already git-ignored), are content-hashed, and are deleted with the run's other artifacts.

**Deterministic preview checks (before a human sees it).** The run is marked NOT_TESTED, never "passed", when Chrome isn't available.

| Check | Rule |
|---|---|
| Self-contained | No external `src`/`href`, no `fetch`/`XMLHttpRequest`/`WebSocket` usage, size ≤ 400 KB |
| Banner | Simulated-data banner present |
| States | Every state named in the spec is reachable (`data-preview-state="…"` + in-page state switcher) |
| Renders | No console errors or exceptions at 1440/768/390 |
| Responsive | No horizontal overflow at any width (the U1 probe, reused) |
| Accessibility basics | Labelled inputs, focus-visible styles, contrast of declared token pairs ≥ 4.5:1, landmark + `h1` |
| Consistency | Colours and fonts used ⊆ inventory tokens ∪ declared-NEW tokens |

A failure triggers an automatic regeneration with the check output as feedback (bounded, max 2). This mirrors the `llm-standin` self-test loop. Failing again sets status `NEEDS_ATTENTION`, and the failures are shown to the user.

### 5.5 Iteration, versioning and approval (UX §7–§10)

**Task-state addition** (additive, in `engine/states.py`):

```
COMPLETED → AWAITING_REVIEW            (design checks passed; human decision required)
AWAITING_REVIEW → VERIFIED             (approve vN)
AWAITING_REVIEW → RETRYING             (request changes → new version; NOT a failure)
AWAITING_REVIEW → CANCELLED            (reject design)
```

Design iterations are therefore **not** recorded as failures. They don't affect "false successes caught", the first-pass rate or the retry budget. They get their own counter, `design_iterations`, and their own soft limit (default 8, configurable). Each iteration is a new contract version whose `previous_attempts` carries:
- the user's feedback;
- the previous `DesignPackage`;
- the accumulated `locked_decisions`.

**Feedback interpretation.** The designer classifies the feedback into `change_level` (Polish / Component / Workflow / Redesign) and lists `changed_regions`. A deterministic guard diffs the component list of vN-1 and vN. For POLISH and COMPONENT changes, edits to components outside `changed_regions` produce a warning: "unrequested change to Filters panel". The user can also pin the scope in the UI (an "Only change: …" selector). Anything the user explicitly approved or pinned goes into `locked_decisions`. The validator fails a version that silently drops a locked decision.

**Approval bound to a version.**
- Approve records `Decision(subject="design:T-02@v4", kind=APPROVED, actor, reason)` together with `preview_sha256` and `spec_sha256`.
- When the downstream contract is built, POA checks that the approved hashes match the stored v4 artifact. Any later change creates v5, so the v4 approval can never apply to v5 automatically.
- The report shows `Requirement R-002 · Design v4 · APPROVED by alice at 2026-…`.

**Policy** (in `config/policy.toml`; the project or run can only tighten it, following the existing `most_restrictive` pattern):

```toml
[design]
mode = "required"            # off | optional | required  — required: every UI_DEVELOPMENT task needs an approved UI_DESIGN ancestor
max_iterations = 8
preview_checks = "required"  # required | advisory
```

**UI impact detection (deterministic).** A requirement has UI impact when `type == UI`, or a planned task is `UI_DEVELOPMENT`, or `files_hint` touches UI files (`.html .css .scss .tsx .jsx .vue .svelte .cshtml .razor`). Planner prompt rule: add a `UI_DESIGN` task upstream of such tasks. `validate_plan` rule: under `mode = required`, a `UI_DEVELOPMENT` task with no `UI_DESIGN` ancestor covering the same requirement is an **ERROR**. That feeds the existing bounded replanning loop, so the guarantee doesn't depend on the model.

### 5.6 Preview workspace (dashboard)

The workspace is a new run-detail tab, **Design**, plus a decision-panel callout "Design review needed: T-02 v3". It is built with the existing components and the new `dialog`.

```
┌ Design · T-02 Monthly leave report screen ── v3 ▾ (v1 v2 v3) ── [Compare]  status: Awaiting review ┐
│ ┌──────────── Preview canvas ─────────────────────────┐ ┌──── Design summary ─────────────────────┐ │
│ │ [Desktop][Tablet][Mobile]   state: [Default ▾]      │ │ Requirement R-002 · objective           │ │
│ │ ┌────────────── sandboxed iframe ──────────────────┐│ │ Key decisions (🔒 locked ones marked)   │ │
│ │ │  Preview — simulated data, no backend            ││ │ Components  REUSE .card (app.css:61)    │ │
│ │ │  …                                               ││ │             EXTEND table → sortable     │ │
│ │ └──────────────────────────────────────────────────┘│ │             NEW  filter bar             │ │
│ │ checks: ✓ renders ✓ no overflow ✓ a11y basics       │ │ Limitations                              │ │
│ └─────────────────────────────────────────────────────┘ │ Changes since v2                         │ │
│                                                         ├──── Request changes ─────────────────────┤ │
│                                                         │ [textarea: "Move filters above table…"] │ │
│                                                         │ Scope: (auto) Polish Component Workflow │ │
│                                                         │        Redesign · Only change: [region] │ │
│                                                         │ [Request changes]                       │ │
│                                                         ├──────────────────────────────────────────┤ │
│                                                         │ [Approve v3]  [Reject design…]          │ │
│                                                         └──────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Compare**: two iframes side by side (vA and vB at the same viewport and state) plus a structured diff of the specs (components added, removed or changed; tokens changed; locked decisions).
- **Mobile**: canvas and panel stack; viewport buttons still work, because the iframe is scaled.
- While a new version is generating, the canvas shows the previous version with an "Generating v4…" overlay. Approving is disabled until v4 is ready or the user picks an existing version.

### 5.7 Handoff to implementation (UX §11)

`TaskContract` gains one optional field: `design_handoff: DesignHandoff | None = None`. Old stored contracts remain valid. The field is included in `content_hash`.

```
DesignHandoff {
  requirement { keys, original quotes, business objective, expected functionality },
  approved { design_task, version, preview_url, preview_sha256, spec_sha256, approved_by, approved_at, conditions },
  layout, component_hierarchy, components: [ComponentDecision with file refs],
  tokens { colors, typography, spacing, radius, shadows } (by token name, not raw values), responsive rules,
  interactions, workflow, states, validations, error/loading behaviour, navigation,
  existing_context { frameworks, files/pages to touch, components to reuse/extend },
  instructions { scope_in, scope_out, dependencies, acceptance_criteria (derived from spec), expected artifacts, tests }
}
```

The `_issue_contracts` step fills it from the **approved** version when the `UI_DESIGN` dependency is VERIFIED. That happens at dispatch time, because contracts already re-version at dispatch. The handoff also generates acceptance criteria such as "TAC-n: filter bar above the table at ≥1024 px; stacked at <768 px", so verification has concrete targets.

**Deviation protocol.** A frontend agent that can't follow the design returns `status=BLOCKED`, `failure_category=SPECIFICATION`, and a `design_deviation` evidence item (what, why, proposed change). Recovery adds one rule: SPECIFICATION + design_deviation on a task with a `design_handoff` re-opens the design task with the deviation as feedback (`RETRYING`). That produces vN+1 and needs a fresh approval. The UI task waits on it. The user is notified through the existing webhook.

### 5.8 Implementation verification against the approved design (UX §12)

These additions go in `verify.py` and apply only to tasks with a `design_handoff`. Independence is kept: the **verifier** role judges, not the designer.

| Level | Check |
|---|---|
| L1 deterministic | Existing checks (tests, diff vs claimed changes). New checks: no new UI library unless the handoff allowed it; no duplicate of a component marked REUSE/EXTEND (inventory diff of worktree vs base); tokens used ⊆ handoff tokens |
| L2 rendered (when `ui_url`/start command configured and Chrome available) | Start the app from the worktree, render the target pages at 1440/768/390. Collect console errors, broken assets, overflow, focus styles and labelled inputs. Capture screenshots. |
| L3 reasoning + vision | The verifier receives the approved preview screenshots, the implementation screenshots, the spec and the diff. It returns per-criterion MET/PARTIAL/NOT_MET plus `unapproved_design_changes`. |
| Outcome | Mismatches fixable within the design follow the existing retry with feedback. Mismatches that need a design decision go back to the design task (§5.7). Without a runnable UI, L2 and L3 visual fall back to INSPECTION of the diff against the spec, and the verification says "visual compliance NOT_TESTED". This is never reported as verified. |

### 5.9 Continuous improvement (UX §20 Phase 9)

- Approved `locked_decisions` and component choices are written to `KnowledgeStore` as `kind="design_decision"`, provenance `USER_CONFIRMED`. Rejected-with-reason designs are written as `HYPOTHESIS`.
- The next design for the same project receives them as authoritative context.
- Iteration count per design and a first-version approval rate are added to the Agents page, so the design agent's quality is measured the same way executors' quality is.

### 5.10 Design research, library selection and browser testing (owner addition, rev 2)

The owner's 11-step workflow maps onto the architecture as follows.

| Owner step | Where it happens |
|---|---|
| 1 Analyse requirements, identify UI/UX changes | Analyst (`RequirementType.UI`) + deterministic UI-impact rule (`poa/planning/design.py`) |
| 2–3 Inspect framework, architecture, UI, styles, components, dependencies; analyse current screens | Scanner tech stack + UI inventory (§5.3, P4) + optional rendered screens (Playwright) |
| 4 Research inspiration; pick components, libraries, layouts, colours, typography, UX patterns | **Design resource catalog** (`config/design_resources.toml`, `poa/design_resources.py`): see below |
| 5–7 Preview, explicit approval, revise until approved | §5.4–§5.6 (P5–P6) |
| 8 Hand the approved design to the coding agent | `DesignHandoff` in the contract (§5.7, P7) |
| 9 Implement while keeping existing functionality | Existing executor agents + POA's L1 checks (tests, diff vs claim) |
| 10 Browser testing, responsiveness, UI validation, fixes | §5.8 with **Playwright** as the runner (P8); failures go back through the existing retry-with-feedback loop |
| 11 Final implementation + summary | Run report gains a "Design" section: approved version, deviations, rendered-check evidence |

**Research without scraping.** The catalog holds the 33 resources the owner listed, grouped into eight categories:
inspiration, components, styling, animation, icons, assets, charts and testing. Each entry records how it may be
adopted (`reference`, `dependency`, `copy-in`, `asset`, `tool`), the stacks it needs, where it fits (enterprise or
marketing), a license summary and cautions.

- Inspiration sites (Dribbble, Behance, Mobbin, Awwwards, Refero, SaaSFrame, Land-book, Figma Community) are
  **reference-only**. Their content is copyrighted, and several need a login or subscription, so POA does not
  fetch them automatically.
- The designer uses them for patterns, and names in the spec which pattern informed a decision ("filter bar above
  table, as in SaaS admin screens").
- Copying a design or asset from them is a validation error.
- Live web research can be added later as an optional tool. It is deliberately not a dependency of the pipeline.

**Library selection rule** (`check_dependencies`, deterministic):

| Proposed resource | Result |
|---|---|
| Already in the project (from `package.json`) | Fine: reuse |
| Compatible with the stack + justification in the spec | Allowed. Shown to the approver as **NEW DEPENDENCY** with its license |
| Compatible but no justification | ERROR: the design goes back to the designer |
| Incompatible stack (e.g. shadcn/ui in a plain-HTML project) | ERROR |
| An inspiration site used as code or assets | ERROR |
| Decorative/marketing resource (Aceternity, Magic UI, GSAP, Three.js…) in an enterprise app | WARNING; allowed only when a requirement asks for the effect |
| Not in the catalog | WARNING plus mandatory human review |

The designer prompt only lists entries that fit the project's stack, existing ones first, so
"do not blindly introduce libraries" is enforced twice: in what the model sees and in what is accepted.

**Playwright instead of raw CDP.** The audit used a hand-written DevTools-protocol probe. P5 and P8 replace it with
Playwright for Python:
- an optional extra, `pip install -e ".[ui]"`, so it is not a core dependency;
- driving the **already installed** Chrome or Edge (`channel="chrome"` / `"msedge"`), so no browser download is
  needed;
- Storybook stays a later option for real-component previews (D-U4).

Without Playwright or a browser, every rendered check reports NOT_TESTED, never "passed".

---

## 6. Implementation roadmap

| Phase | Deliverable | Main files | Exit criterion |
|---|---|---|---|
| **P1 Audit** | This document | — | Owner approval |
| **P2 UI fixes** | §4 items 1–7 | `static/app.css`, `static/app.js`, `metrics.py`, `execution.py` (cancel), `contracts/agent.py` (DecisionKind) | CDP probe: 0 overflow routes at 390/768/1440, focus ring present, details survive refresh; tests green; screenshots before and after |
| **P3 Agent + routing** | `TaskType.UI_DESIGN`, `agents/uiux-design.toml`, `designer` role, `design` adapter, `[design]` policy, UI-impact detection, planner rule + `validate_plan` rule | `contracts/common.py`, `planning/dag.py`, `analysis/prompts.py`, `policy/engine.py`, `adapters.py`, `config/*` | Unit tests: UI requirement ⇒ plan contains UI_DESIGN upstream of every UI_DEVELOPMENT; plan without it is rejected under `required` |
| **P4 UI inventory** | `intel/ui_inventory.py`, `UIInventory` contract, ComponentDecision validator | `intel/`, `analysis/validate.py` | On the POA dashboard itself: tokens, components (.card/.badge/…), routes and breakpoints extracted with resolvable evidence |
| **P5 Preview** | `DesignPackage`, designer prompt, preview checks, `/preview` route with CSP + sandbox, Design tab (canvas, summary) | `server.py`, `static/*`, new `poa/design.py` | A UI requirement on a demo project produces v1 that passes the checks; the iframe can't reach `/api` (test asserts CSP header + sandbox attribute) |
| **P6 Iteration** | `AWAITING_REVIEW` state, request-changes flow, change levels, locked decisions, scope guard, version list + compare | `engine/states.py`, `execution.py`, `static/*` | Three-iteration test: a POLISH request leaves untouched components identical; a locked decision survives a REDESIGN request or is flagged |
| **P7 Approval + handoff** | Version-bound approval with hashes, `DesignHandoff` in contract, deviation protocol | `pipeline.py`, `contracts/plan.py`, `execution.py` | Approving v4 and then producing v5 leaves the UI task blocked until v5 is approved; the handoff appears in the dispatched contract |
| **P8 UI verification** | Design-compliance checks L1–L3, optional rendered L2 | `verify.py`, new `poa/render.py` (CDP, optional) | Injected deviation (different layout) ⇒ NOT_MET with evidence; no Chrome ⇒ NOT_TESTED, never VERIFIED |
| **P9 Learning** | Design knowledge, design metrics | `store/db.py`, `metrics.py`, `static/*` | Approved decisions reappear as context in the next design run for the same project |

P2 is independent and can ship first. P3 → P7 form the critical path for "requirement → preview → approval → handoff". P8 needs a runnable target UI (see D-U3).

---

## 7. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| The preview is HTML/CSS, not the project's real components, so the implementation can drift | Approved look ≠ shipped look | Inline the real tokens + component CSS; generate concrete acceptance criteria from the spec; L3 visual compliance; limitations stated in the preview |
| The model "redesigns everything" on a small request | Lost approved decisions | `change_level` + `changed_regions`, deterministic component-diff guard, `locked_decisions` validator, scope pin in the UI |
| Visual judgement by a model is unreliable | False VERIFIED | Deterministic checks first; vision verdict is one input; human approval stays final for the design; rendered checks never faked |
| Generated HTML runs inside POA | XSS / data access | Opaque-origin sandbox, strict CSP with `connect-src 'none'`, separate route, size limit, static checks |
| Cost and latency of iterations (an Opus preview of 10–20 k output tokens ≈ $0.20–0.40 and 1–2 min per version) | Budget, user waiting | Per-run cost cap already exists; lower effort for POLISH; show the previous version while generating; `max_iterations` |
| Chrome is not a project dependency | Rendered checks unavailable | Optional capability, explicit NOT_TESTED; documented setup |
| State-machine and enum changes on persisted data | Old runs break | Additive only (new state, task type, decision kinds, optional contract field); state-machine tests extended |
| No real frontend agent exists yet | UI tasks executed by the test stand-in | The handoff is agent-agnostic. The `llm-standin` proves the flow; a real frontend agent registers by manifest later. |
| Demo target has no UI | Can't demonstrate "existing UI analysis" | D-U3 |

## 8. Dependencies

- A model backend with the new `designer` role. Anthropic recommended (`claude-opus-5-5`, effort `high` for REDESIGN/WORKFLOW, `medium` for POLISH). OpenAI and handoff backends work through the same `LLMService`.
- Optional: Chrome/Edge for rendered checks; `ui_url` + start command in the project config for L2.
- No new Python or JS packages are required. CDP is driven with `httpx` + `websockets`, which are already installed transitively via uvicorn.

## 9. Acceptance criteria → how each is demonstrated

| UX §21 criterion | Demonstrated by |
|---|---|
| Existing UI audited, high-priority issues fixed, responsive addressed, no regressions | §3 audit; P2 CDP probe before/after (overflow 15→0 routes), screenshots, full test suite |
| Agent registered in the existing architecture | `agents/uiux-design.toml` loaded by `load_registry`, routed by `route()`, visible on Agents page |
| Analyses UI requirements, inspects existing app, identifies reusable components | UI-impact tests; `UIInventory` with resolvable evidence; ComponentDecision validator |
| Requirement-specific, interactive, isolated, versioned previews in a dedicated workspace | Design tab; preview checks; CSP/sandbox test; `design:{task}` versions |
| Natural-language modification at all four levels, decisions preserved | Iteration tests (POLISH scope guard, locked decisions through REDESIGN) |
| Version-specific approval; no implementation without it | `_promote_ready` + hash-bound approval test (v4 approved, v5 created ⇒ UI task blocked) |
| Handoff with sufficient context; implementation follows the design; reuse | `DesignHandoff` in dispatched contract; L1 duplicate-component and token checks |
| Implementation tested and compared with the preview; results reported accurately | P8 checks; NOT_TESTED when not renderable; report section "Design compliance" |

## 10. Decisions needed from the owner

| # | Decision | Recommendation |
|---|---|---|
| **D-U1** | Approve the P2 UI fixes as scoped in §4 (no visual-identity change)? | Yes. Start here: low risk, independent, fixes two P0s. |
| **D-U2** | Default `[design] mode`? | `required` for runs that contain UI tasks; `optional` per project when the owner wants speed. |
| **D-U3** | Which "existing UI" to demonstrate on? `demo-hr-portal` has no UI. | Add a small HTML/CSS leave-requests page to `samples/demo-hr-portal` (with `ui_url`), so the demo shows inventory → REUSE/EXTEND → preview → handoff → rendered verification end to end. The POA dashboard itself is the second test target. |
| **D-U4** | Preview technology. | v1 self-contained sandboxed HTML using the project's real tokens/CSS. Defer real-component rendering to after P9. |
| **D-U5** | Authorise autonomous implementation of P2 → P7 after approval, or approval phase by phase? | Phase by phase for P2 and P3 (they touch shared contracts), then autonomous through P7 with a demo at the end. |

All recommendations above were accepted by the owner ("begin the development in the above sequence").

---

## 11. Implementation status

| Phase | Status | What changed | Evidence |
|---|---|---|---|
| P2 UI fixes | **Done** | `poa/static/app.css`, `app.js` and `index.html`: layout fix (`minmax(0,1fr)`), spacing/type tokens, focus ring, skip link, `<dialog>` instead of `prompt()`, empty/error/loading states, tablet breakpoint, state-preserving re-render + no polling of finished runs, tabs in URL + ARIA tabs, keyboard-reachable rows, double-escaped tooltips, current-vs-history tasks, frozen stepper for cancelled runs, split approve/reject zones, bounded decisions, clamped summary. Backend: `metrics.py` (`active_tasks`, `tasks_active`, open = not RESOLVED/CLOSED and run not CANCELLED), `DecisionKind` REASSIGNED/RETRIED/CANCELLED, `cancel_run`/`cancel_task` close open failures. | Browser probe at 1440/768/390 px over 19 routes: horizontal overflow on **0 of 57** combinations (was 15 of 19 routes at 390 px). Disclosures survive refresh; tab hash updates; dialog validates; overview shows 16/16 verified and 0 open failures (was 16/57 and 16). `tests/test_ui_status.py`. |
| P3 Agent + routing | **Done** | `TaskType.UI_DESIGN`; `agents/uiux-design.toml` (adapter `design`); `designer` role in `config/models.toml`; `[design]` policy (default `off` until P5) with project-only-tightens; `poa/planning/design.py` (UI-impact detection, `DESIGN_TASK_MISSING` / `DESIGN_AFTER_BUILD`, planner rules), hooked into `Pipeline._plan`; `DesignAdapter` answers BLOCKED honestly until P5; `design` runs in-process like `llm`; resource catalog + adoption rule. | `tests/test_design_agent.py` (11 tests, incl. end-to-end replanning when a design task is missing, and routing that prefers `uiux-design` over stand-ins) |
| P4 UI inventory | **Done** | `poa/intel/ui_inventory.py` + `UIInventory` contract (`poa/contracts/design.py`): frameworks, UI libraries (from `package.json`), CSS custom properties / SCSS variables with scope, palette / font / size / spacing / radius / breakpoint frequencies (with consolidation warnings), CSS component classes with usage counts, React/Vue/Svelte components, pages, 17 UI patterns, routes; `resolves()` validates `path:line` citations | On POA's own dashboard: 83 tokens, both themes, components, patterns and all routes with resolvable citations; backend-only demo project correctly reports "no existing UI" |
| P5 Preview | **Done** | `poa/design.py` (designer prompt, `DesignerOutput` spec + self-contained preview, static checks, bounded auto-regeneration), `poa/render.py` (Playwright, installed Chrome/Edge, network blocked, 1440/768/390: console errors, overflow, accessibility basics, states, screenshots; NOT_TESTED without a browser), `poa/design_api.py` (versions API, preview served from the store with a no-network CSP + `sandbox`), `poa/static/design.js` (Design tab: canvas with viewports, checks, summary, components with citations, states, dependencies, limitations). Design tasks become "verified" only through human approval; failed blocking checks retry with feedback. `[design] mode = "required"` switched on. | `tests/test_design_flow.py`; browser check of the Design tab at 1440/390 px: no overflow, no console errors, preview iframe is sandboxed (parent cannot read its document) |
| P6 Iteration | **Done** | Request changes with scope (Polish / Component / Workflow / Redesign) and "only change" regions; new contract version carries the feedback; `VERIFICATION_PENDING → RETRYING` (not a failure; separate `max_iterations`); previous version + locked decisions passed to the designer; locked-decision and scope guards; version history with statuses (in review, changes requested, superseded, approved, rejected) and side-by-side comparison with component/decision diff | End-to-end test: v1 → feedback → v2 with parent link, no failure records, UI task still waiting |
| P7 Approval + handoff | **Done** | `DesignHandoff` (`poa/contracts/design.py`) in `TaskContract.design_handoff`, attached at dispatch to every UI task whose design ancestor is approved, with the spec, components and citations, states, responsive rules, tokens, approved dependencies, a preview excerpt, source-of-truth rules and a `TAC-DESIGN` criterion. The approval is re-checked against the stored version's SHA-256 hashes at every dispatch; a mismatch or forged approval is never built. Deviation protocol: an implementer that cannot follow the design returns BLOCKED/SPECIFICATION (or a `design_deviation` evidence item). POA reopens the design task (`VERIFIED → RETRYING`) with the reason and parks the UI task; the next approval releases it with the new handoff. The independent verifier receives the approved design for `TAC-DESIGN`. | `tests/test_design_handoff.py`: handoff content, forged approval refused, deviation → v2 → re-approval → T-02 built against v2 and verified |
| P8 UI verification | **Done (static pages)** | `poa/design_compliance.py` runs after normal verification and can only make the verdict stricter. Checks: no dependency added beyond the approved ones; off-token colours reported; changed static pages rendered from the workspace with Playwright (only local files may load) for console errors, overflow at 1440/768/390 and accessibility basics; L3 verifier judges `TAC-DESIGN`. **Limits:** UIs that need a running server are judged by inspection only (reported NOT_TESTED, never passed); no screenshot-vs-preview visual comparison yet | Tests: unapproved `gsap` fails, approved `lucide` passes; overflow/unlabelled input fail in a real browser; paths outside the workspace refused |
| P9 Learning | **Done** | Approved key and locked decisions are stored as USER_CONFIRMED `design_decision` knowledge. Later design tasks of the same project receive them as constraints. Design metrics on the Agents page (`metrics.design_stats`): designs, approved, first-version approval rate, versions to approval, failed preview checks, automatic fixes, design spend | Test: a decision locked in run 1 reaches the design contract of run 2 |

Coordination note: a parallel session owns intake, serverless/Vercel and `pipeline.py`. The design hook in
`Pipeline._plan` was added with its agreement. `intake.js` extends `app.js` through the globals listed at the top of
`app.js`.
