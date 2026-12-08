# Parsing & Orchestration Agent (POA) — Phase 0 Discovery + Phase 1 Architecture Proposal

| | |
|---|---|
| Status | **APPROVED with changes — implementation started** (see Decisions recorded) |
| Date | 2026-11-23 (rev 2) |
| Source requirement | `MASTER PROMPT.txt` (referred to below as **MP**; section numbers are MP sections) |
| Scope of this document | MP §23 Phase 0 (discovery) and Phase 1 (architecture proposal), plus the first cut of Deliverables 1–3 and the requirement coverage matrix (MP §29) |

## Decisions recorded (2026-11-23, by the project owner)

| # | Decision | Effect on this design |
|---|---|---|
| D2 | **POA is standalone. It must not call, import or copy anything from UIG** ("this project is completely different"). | Project intelligence, persistence, LLM access and recovery are all built inside POA. §0.2 is kept only as discovery history. |
| D3 | **Executor agents are out of scope for this team**; other teams build them. | POA owns the agent registry, routing, task contracts, dispatch adapters, result intake and verification. The executor table in §2.3 is replaced by a manifest contract. |
| — | For testing, "the current Claude" stands in for agents and, without an API key, for the model. | `claude-standin` agent manifest (test-only, always out-ranked by real agents) + `handoff` LLM backend that writes each model request to a file and resumes when the response file exists. The `anthropic` backend is used automatically when `ANTHROPIC_API_KEY` is set. |
| D6 | `git init` inside the project folder. | Done; the project has its own repository. |
| D4 | Mochi = AI desktop companion that operates the laptop for the user. | Supported both as a requirement source (`POST /api/intake`, `source: mochi`) and as an executor via the `http` adapter (`agents/_mochi.toml.example`). |
| — | Model credentials: an OpenAI key was provided. | `openai` backend added (gpt-4.1-mini); the Claude backend stays available. Keys live only in the git-ignored `.env`. |
| D1, D5 | Target repo, demo approval policy. | D1 deferred by the owner until the project is complete; demo uses `samples/demo-hr-portal`. Policy default `approve_medium_up`. |

---

## 0. Phase 0 — Discovery findings (evidence-based)

### 0.1 What exists in the target repository

| Finding | Evidence | Consequence |
|---|---|---|
| `Aideathon Agent/` is **empty** (created 2026-11-23). | `ls -la` returned no files. | No existing Parsing Agent, agents, orchestration, persistence, UI, tests or deployment exist. Per MP §3.4.B this is a **new project**. Nothing below claims existing functionality inside this repo. |
| The folder has **no git repository of its own**. `git rev-parse --show-toplevel` resolves to `C:/Users/tledt` (the whole user profile is a repo). | `git rev-parse` output. | **Risk:** a commit here would stage files from the entire home directory. A `git init` inside `Aideathon Agent/` is required before any commit (P0 backlog item). |

### 0.2 Adjacent assets (discovery history only — not used, per decision D2)

The sibling repository `CostQualityOrchestrator` (product name **UIG – Universal Intelligence Gateway**, Python 3.12 / FastAPI, 9.3k LOC in `cqo/`, ~25 test modules) already implements several deterministic building blocks the MP asks for. It is **not** a multi-agent coding ecosystem: it is an LLM gateway. What it gives us:

| UIG module | What the code actually does (verified) | MP capability it maps to |
|---|---|---|
| `cqo/repo/*` (`indexer`, `parsers`, `detect`, `qa`, `store`, `analysis`) | Read-only repository indexing (local / zip / git), tech detection from manifests **with evidence**, symbol/edge graph with provenance (`verified_code` vs `code_pattern`, edges `verified` vs `inferred`), deterministic answers to structural questions (routes, where-defined, **dependents/impact**) backed by `file:line@revision`; LLM narratives labelled `llm_hypothesis`, unknown identifiers flagged. Secrets redacted, never executes repo code, incremental by content hash. | §3.4 Project Intelligence, §3.5 impact analysis, §16 feature catalogue (index), §2.2 evidence |
| `cqo/jobs.py` | Bounded **DAG workflow** runner: step checkpointing, resume after restart, `approval` step that pauses until a human approves, cycle rejection. Limits: 20 steps, 2 attempts. | §8 DAG, §10 resume, §6 approval gate (pattern) |
| `cqo/recovery.py` | Failure **categories** → targeted **actions** (retry, provider fallback, escalate model, reduce context, clarify, fail), bounded attempts/escalations. | §13 failure classification & bounded recovery (pattern; categories need extending) |
| `cqo/memory.py` | Memory with **provenance** (`verified`, `user_stated`, `system_observed`, `inferred`); inferred memories never injected as facts; conflicting writes recorded, not overwritten; `correct()` supersedes with a new version; selective retrieval. | §15 / §15.1 learning policy — almost exactly |
| `cqo/capabilities.py` | Capability registry: JSON-schema inputs/outputs, scopes, read/write side effects, cost/latency, version, measured reliability; **write capabilities require approval**; per-request discovery. | §7 Agent Registry (pattern) |
| `cqo/validation.py` | Deterministic checks first; error/warn tagging; failure category hand-off to recovery. | §12 Level 1 + Level 4 rule "deterministic failures can't be overridden" |
| `cqo/registry.py`, `router.py` | Model registry with health/circuit breaker and measured stats; cheapest-model-meeting-quality-floor routing. | §20 model strategy |
| `cqo/ledger.py`, `observability.py` | Per-step cost ledger, OTel/Prometheus. | §19 observability, §20 cost tracking |
| `cqo/mcp.py` | UIG is an MCP server (`/mcp`) and can import external MCP servers; write tools need approval; calls audited. | §7 agent/tool integration, §18 tool access control |

**Limitations of UIG that matter here (verified in its README):** the drop-in endpoint does **not** support tool calling or structured JSON output, and its stores are SQLite. Both are central to this system, so UIG cannot simply be the LLM gateway for POA today.

### 0.3 What does **not** exist anywhere (must be built)

Requirement model + versioning, requirement intake/normalization with source anchors, gap classification (EXISTING/REUSE/EXTEND/NEW/CONFLICT/UNKNOWN), task contracts, agent result contracts, the specialised **executor agents** themselves, independent verifier, approval-policy hierarchy, requirement coverage matrix, change-impact on running plans, POA UI.

### 0.4 Ambiguities found in the source requirement

| # | Ambiguity | Why it matters | Working assumption (until confirmed) |
|---|---|---|---|
| A1 | The MP assumes an "existing multi-agent ecosystem"; none exists here. | Defines whether we build executors or only orchestrate. | We build a **small, configurable set of executor agents** and an adapter interface so external agents can be registered later. |
| A2 | **Which projects** will POA analyse and modify? | Drives parsers, DB introspection, build/test commands. MP mentions *stored procedures* → likely SQL Server / .NET (cf. sibling repos `TLEDMS`, `Corporate-Consoles`). | First target: one **.NET + SQL Server** repo and one Python repo. Project-specific commands live in a per-project profile, not in code. |
| A3 | "**Mochi**" and "**Granula**" sources. | Intake adapters. | "Granula" = **Granola** (meeting notes; an MCP connector exists). "Mochi" unknown — needs clarification. Both are adapters behind one interface, so this does not block the architecture. |
| A4 | Relationship to UIG: depend on it, copy from it, or build POA inside it? | Coupling, deployment, ownership. | **Decided (D2): standalone — nothing from UIG is used.** |
| A5 | Hackathon scope ("Aideathon") vs. the full MP. | MP is enterprise-scale. | Phase-1 architecture is the full target; the roadmap's **P0/P1 slice is demo-able end-to-end**; P2/P3 are explicitly deferred. |

---

## 1. Architecture principles applied

1. **Smallest effective architecture** (MP §24): **one service, one database, three LLM roles** (Analyst, Planner, Verifier) plus executor agents. Every other MP "component" is a **deterministic module** inside the service.
2. **LLM proposes, code disposes** (MP §2.7, §10): an LLM never changes state directly. It returns schema-validated JSON (Claude structured outputs); deterministic validators accept, downgrade or reject it.
3. **Evidence or downgrade:** any claim without resolvable evidence is automatically downgraded (e.g. `EXTEND` without a resolvable `file:line@rev` → `UNKNOWN`; a requirement whose quoted source span does not exist verbatim in the source → rejected).
4. **Append-only history:** every state change is an event; contracts and requirement versions are immutable; edits create new versions (MP §9, §17, §19).
5. **Configuration over code:** agents, policies, risk rules, model routing and project profiles are versioned config files loaded into the DB. No agent names in orchestration logic.

---

## 2. Proposed architecture

### 2.1 Logical diagram (adapted from MP §26)

```mermaid
flowchart TD
  subgraph SRC[Sources - untrusted]
    U[Chat / text] & F[PDF, DOCX, images] & T[Transcripts / Granola MCP] & K[Tickets, email, Mochi*]
  end
  SRC --> IN[Intake adapters<br/><i>deterministic</i>]
  IN --> NZ[Normalizer: SourceDocument + anchored segments<br/><i>deterministic; raw kept, sha256</i>]
  NZ --> RA[Requirement Analyst<br/><i>LLM role: extract + analyse</i>]
  RA --> RV{{Requirement validator<br/>quote-in-source, schema, confidence labels}}
  RV --> PI[Project scanner<br/><i>deterministic, read-only</i>]
  PI --> IDX[(Project index<br/>files, symbols, routes, SQL objects)]
  IDX --> CS[Evidence search<br/>file:line@revision]
  CS --> GA[Gap & Impact Analyst<br/><i>LLM role, same Analyst</i>]
  GA --> EV{{Evidence validator<br/>unresolvable evidence => UNKNOWN}}
  EV --> RP[Risk & Policy engine<br/><i>deterministic</i>]
  RP --> GATEA{Gate A: clarification?}
  GATEA -->|yes| HUM1[Human: clarify] --> RA
  GATEA -->|no| PL[Planner<br/><i>LLM role: solution + task DAG</i>]
  PL --> DV{{DAG & contract validator<br/>cycles, coverage, criteria, capability exists}}
  DV --> RT[Agent Router<br/><i>deterministic capability match + scoring</i>]
  RT --> GATEB{Gate B: approval?}
  GATEB -->|yes| HUM2[Human: approve plan] --> EN
  GATEB -->|no| EN[Execution Engine<br/>state machine, leases, concurrency, resume]
  EN --> AD[Agent adapters]
  AD --> EX1[Executor agents<br/>Claude Agent SDK, isolated git worktree]
  AD --> EX2[External agents<br/>MCP / HTTP]
  EX1 & EX2 --> RC[Result collector<br/>schema check, artifacts, diffs]
  RC --> V1[L1 deterministic: build, test, lint, scope-of-diff]
  V1 --> V2[L2 evidence check]
  V2 --> V3[L3 Verifier<br/><i>LLM role, fresh context, different agent</i>]
  V3 --> V4{{L4 verdict combiner<br/>deterministic}}
  V4 -->|VERIFIED| REP[Report builder]
  V4 -->|failed| RCV[Recovery: classify -> policy table]
  RCV -->|transient / execution / verification| EN
  RCV -->|planning| PL
  RCV -->|specification| RA
  RCV -->|blocked| HUM3[Human] 
  REP --> KN[Knowledge manager<br/>provenance-gated writes]
  KN --> DB[(PostgreSQL<br/>event log, entities, knowledge)]
  EN --> DB
  DB --> UI[POA Console<br/>React]
```

`*` Mochi: source to be clarified (A3).

### 2.2 Component decisions — LLM, deterministic, or hybrid (MP §24)

| MP responsibility | Implemented as | Why |
|---|---|---|
| Intake Processor | **Deterministic** adapters (`text`, `file`, `mcp_source`, `ticket`) | Parsing formats is code (MP §20). PDF/image text extraction uses a library first; Claude vision only for scanned/diagram content. |
| Requirement Extractor + Requirement Analyst | **One LLM role: Analyst** (two calls: extract, then analyse) | Splitting into two agents adds hand-offs without added independence. |
| Project Analyst / Codebase Researcher / Feature Discovery | **Hybrid**: deterministic POA project scanner and evidence search (`poa/intel`); an Analyst call only to interpret | The structural questions are answered without an LLM and with exact evidence. |
| Gap & Impact Analyzer | **Analyst role** + deterministic evidence validator | Classification needs judgement; evidence needs proof. |
| Solution Architect + Task Planner | **One LLM role: Planner** | Solution and decomposition are one reasoning act; the DAG validator keeps it honest. |
| Agent Router | **Deterministic** | Capability matching and scoring must be reproducible (MP §2.7). |
| Execution Orchestrator + Monitoring | **Deterministic** engine | State, leases, retries, timeouts are critical controls. |
| Verification Agent | **LLM role: Verifier** + deterministic L1/L2/L4 | Must be independent from executors (MP §12): separate prompt, fresh context, receives the diff and evidence, receives the executor's narrative only as a labelled *claim*. |
| Recovery Planner | **Deterministic** classifier + policy table; LLM only for root-cause text of non-trivial failures | Bounded and auditable. |
| Knowledge Manager | **Deterministic** (provenance rules of MP §15.1) | Provenance gating must not depend on a model. |
| Reporting Agent | **Deterministic** assembly from DB + one short LLM narrative labelled as such | The report's facts come from records, never from model memory. |

Result: **3 LLM roles** in the orchestrator + **N executor agents** (configured).

### 2.3 Executor agents (built by other teams — POA defines the contract)

POA does not implement executors (decision D3). An agent joins by adding `agents/<id>.toml` (schema: `AgentManifest` in `poa/contracts/agent.py`; template: `agents/_example-real-agent.toml.example`) declaring capabilities, supported task types, permissions, execution mode and adapter. It receives a `TaskContract` and must return an `AgentResult` (`poa.agent_result/v1`). The router always prefers a real agent over the `claude-standin` test agent; a task no agent can do is `BLOCKED` with the missing capability named. Adapter types: `handoff` (implemented: contract/result files), `http` and `mcp` (planned).

### 2.4 Communication model

* **Hub-and-spoke only.** Agents never talk to each other (MP §25 "excessive agent-to-agent communication"). All context flows from the engine via task contracts, and all output flows back via result contracts.
* **Dependencies pass artifacts, not conversations:** a downstream contract references upstream `AgentResult.artifacts` and a summary, retrieved selectively (MP §15.2).
* **Engine ↔ agent:** in-process async call for SDK agents; JSON over HTTP/MCP for external agents. Every call carries `execution_id`, `task_id`, `contract_version`.
* **Events:** the engine appends `ExecutionEvent`s; the UI subscribes via Server-Sent Events. There is no message broker in P0/P1: a Postgres-backed queue with row leases (`SELECT … FOR UPDATE SKIP LOCKED`) is enough and keeps one moving part.

### 2.5 Persistence model (detail in Phase 2)

* **SQLAlchemy Core**: SQLite for local runs and tests, PostgreSQL for a shared deployment (same code, different `POA_DB` URL).
* **Blob store** (local directory → S3-compatible later) for raw sources, artifacts and logs, addressed by sha256.
* **Append-only `execution_event`** table, with current state projected onto entity rows in the same transaction.
* Core entities (to be validated in Phase 2): Project, ProjectProfile, SourceDocument, SourceSegment, Requirement, RequirementVersion, Analysis, GapFinding, Decision, Plan(version), Task, TaskDependency, TaskContract(immutable, hashed), AgentManifest, AgentExecution, AgentResult, Artifact, Verification, Approval, Failure, KnowledgeItem, ExecutionEvent, EvalCase/EvalRun.

### 2.6 Lifecycles

**Task state machine** (MP §10), owned by a transition table in code:

```mermaid
stateDiagram-v2
  [*] --> CREATED --> PLANNED
  PLANNED --> AWAITING_APPROVAL
  PLANNED --> READY: policy auto-approve and deps met
  AWAITING_APPROVAL --> APPROVED
  AWAITING_APPROVAL --> REJECTED
  APPROVED --> READY: deps met
  READY --> DISPATCHED --> RUNNING
  RUNNING --> COMPLETED
  RUNNING --> FAILED
  RUNNING --> BLOCKED
  COMPLETED --> VERIFICATION_PENDING
  VERIFICATION_PENDING --> VERIFIED
  VERIFICATION_PENDING --> FAILED
  FAILED --> RETRYING: retry budget left and recoverable
  RETRYING --> DISPATCHED
  BLOCKED --> READY: blocker resolved
  PLANNED --> SUPERSEDED
  READY --> SUPERSEDED
  BLOCKED --> SUPERSEDED
  RUNNING --> CANCELLED
  READY --> CANCELLED
```

Every transition row stores: previous state, new state, actor (system / agent id / user id), reason, evidence refs, `agent_execution_id`, timestamp. An LLM may *recommend* a transition; `transition()` rejects illegal ones.

**Requirement lifecycle:** `DRAFT → ANALYSED → (CLARIFICATION_NEEDED ↔ ANALYSED) → APPROVED → PLANNED → IN_EXECUTION → VERIFIED | PARTIALLY_VERIFIED | FAILED`. Any change creates `RequirementVersion n+1`. The change-impact diff (MP §17) marks each affected task as *still valid*, *update* (new contract version), *cancel*, *re-run* or *re-verify*.

**Verification lifecycle:** L1 → L2 → L3 → L4. L4 rules are deterministic: any L1 failure ⇒ `FAILED_VERIFICATION`; any acceptance criterion with no evidence ⇒ at best `PARTIALLY_VERIFIED`; L3 warnings ⇒ `VERIFIED_WITH_WARNINGS`; no runnable check ⇒ `NOT_VERIFIABLE`.

**Approval lifecycle:** policy resolution = most restrictive of global → project → requirement → task. Deterministic risk rules (e.g. touches auth, payments, migrations, deletes data, cross-module, production deploy ⇒ high) set a **floor**; an LLM-suggested risk can **raise** it but never lower it.

### 2.7 Failure recovery (MP §13)

The policy table maps each category (Transient, Execution, Specification, Planning, Verification, Blocked) to an action, max attempts, backoff and escalation. Each retry contract carries: previous attempt id, error, root cause, failed criteria, verifier feedback and suggested correction, so the same prompt is never simply repeated. Global guards: per-requirement cost cap, per-task attempt cap, wall-clock timeout, and stalled-lease detection via heartbeats.

### 2.8 Security & trust boundaries (MP §18)

| Boundary | Control |
|---|---|
| Source documents → Analyst | Content passed as **data blocks** with explicit "untrusted data, not instructions" framing; the Analyst has **no tools**. Extracted requirements must quote their source span verbatim (validated), which limits injected "requirements". |
| Analyst/Planner → Engine | Only schema-valid JSON is accepted; no free-text commands. |
| Engine → executor | Least-privilege tool allow-list per manifest; each agent runs in its **own git worktree** on a throwaway branch; Bash allow-list; no network unless the manifest grants it; no secrets in prompts (secret references resolved by adapters). |
| Executor → repo | Scope check: a diff touching files outside the contract's declared scope fails L1. **No push, merge or deploy** without an Approval record. |
| DB introspection | Read-only connection; schema and stored-procedure text only, no data rows by default. |
| POA itself | Cannot create or modify its own policies or permissions (writes to policy tables require a human actor). |

### 2.9 Model strategy (MP §20) — Claude API

* All LLM calls go through **one internal `LLMClient`** (official `anthropic` Python SDK) using **structured outputs** (`client.messages.parse` / `output_config.format`). Forced `tool_choice` is not available on current models, so schemas, not forced tools, enforce shape.
* **Default model for every role: `claude-opus-5-5`** with adaptive thinking; effort set per role in config (Opus 5.5 defaults to `medium`, so it is always set explicitly): Analyst `high`, Planner `high`, Verifier `high`, classification/summaries `low`.
* **Configurable cheaper tiers** (`claude-sonnet-5-5`, `claude-haiku-5-5`) exist in the routing table for lightweight operations, but switching a role to them is **an owner's decision after an eval run** (Phase 9), not a default.
* Refusal handling: check `stop_reason == "refusal"`; server-side fallback enabled.
* Prompt caching: stable system prompt + schemas first, volatile requirement content last.
* Executors: **Claude Agent SDK** (self-hosted; built-in Read/Edit/Bash/Grep + permissions + subagents). Alternative: Managed Agents (Anthropic-hosted sandbox, "outcomes" grader) — see decision D3.
* Every call records tokens, cost, latency, model and status in the `llm_calls` table, which also serves as the call cache.

---

## 3. Deliverable 2 + implementation status (standalone)

Status: **DONE** = implemented and covered by tests; **PARTIAL** = core implemented, listed gaps remain.

| Req | Capability (MP §) | Where | Status | Remaining gaps |
|---|---|---|---|---|
| R01 | Intake & normalization with anchors (3.1–3.2) | `poa/intake/normalize.py`, `POST /api/intake` | DONE | Markdown, text, DOCX (incl. tables), PDF, transcript, e-mail, JSON ticket, dashboard upload, connector intake (Mochi/Granola/tickets), and images via the `vision` role. Image-derived text is marked model-derived and can never make a requirement CONFIRMED. |
| R02 | Requirement model, confidence, verbatim-quote validation (3.3, 4) | `poa/contracts/requirement.py`, `poa/analysis/validate.py` | DONE | — |
| R03 | Business-logic / edge-case analysis (5) | Analyst prompt + schema; measured by `poa eval` | DONE | Quality depends on the model; see the evaluation results. |
| R04 | Project intelligence; new-project mode (3.4) | `poa/intel/scanner.py` (files, tech stack, symbols, routes, SQL files, live database via `--db-url-env`) | DONE | Live database: tables, views, columns (any SQLAlchemy dialect) plus procedures/functions (SQL Server, PostgreSQL), metadata only. C#/TS/Java symbols are pattern-based, Python uses a real parser. |
| R05 | Gap & impact with evidence enforcement (3.5) | `validate_gap`; an EXISTING claim must be proven by a TESTING task (`dag.py`) | DONE | — |
| R06 | Gate A / Gate B, risk floors, approval modes (6) | `poa/policy/engine.py`, `config/policy.toml`, `config/projects/*.toml`, `poa policy` | DONE | Global, project, run, requirement and task levels; the most restrictive wins and overrides can only tighten. Questions a human already answered do not block Gate A again. |
| R07 | Agent registry & capability routing with measured reliability (7) | `poa/planning/registry.py`, `measured_reliability()` | DONE | — |
| R08 | Task DAG + validation, parallel waves (8) | `poa/planning/dag.py` | DONE | — |
| R09 | Immutable, hashed, versioned task contracts (9) | `_issue_contracts`, `dispatch`, `recover` | DONE | A contract is finalised in place only before first dispatch; every retry is a new version. |
| R10 | Execution engine: dispatch, concurrency, timeouts, cost cap, cancel task/run, reassign, resume after restart (10) | `poa/execution.py`, `poa/engine/`, `poa/adapters.py`, `poa/server.py` | DONE | Adapters: handoff, http, MCP (Streamable HTTP), llm (test, self-testing). Per-run locks; agent work runs outside the lock; runs progress in parallel. |
| R11 | Agent result contract & intake validation (11) | `AgentResult`, `collect` | DONE | — |
| R12 | Independent verification L1–L4 (12) | `poa/verify.py` (real diff, project tests in a worktree, evidence per criterion, verifier role, deterministic verdict) | DONE | — |
| R13 | Failure classification & bounded recovery with feedback (13) | `recover`, `retry_task`, `cancel_task` | DONE | — |
| R14 | Reporting & decision presentation (14) | `poa/report.py`, dashboard decision panels, `poa/notify.py` (Slack/Teams/JSON webhook) | DONE | — |
| R15 | Persistent knowledge with provenance; relevance retrieval into prompts (15) | `KnowledgeStore` | DONE | Retrieval is by keyword overlap (no embeddings). |
| R16 | Feature catalogue (16) | `knowledge` rows of kind `feature` (CODE_VERIFIED from gap evidence, TEST/EXECUTION_VERIFIED from verified tasks) | DONE | — |
| R17 | Requirement versioning & change impact (17) | `change_requirements`, `_delta_analysis`, `_change_impact`, `_apply_change` | DONE | Change requests after contracts: delta analysis merged deterministically, per-task impact (keep / replace / cancel / rework / review-removed), delta plan merged with kept work, applied only at Gate B approval. |
| R18 | Security & trust boundaries (18) | Untrusted-data framing, deterministic prompt-injection guard (text and images), verbatim quotes, isolated worktrees, scope checks, dashboard login, intake/agent tokens | DONE | Login is token-based (`POA_DASHBOARD_USERS`); for company-wide use, put it behind your SSO. |
| R19 | Observability & audit (19) | `events`, `llm_calls`, dashboard | DONE | No Prometheus/OTel export. |
| R20 | Model strategy & cost (20) | `poa/llm/service.py` (Anthropic, OpenAI, handoff), `config/models.toml`, call cache, cost cap | DONE | — |
| R21 | Evaluation dataset & metrics (21) | `poa/evals.py`, `evals/cases/` (12 cases) | DONE | Expand towards 20+ cases with real BRDs. |
| R22 | UI (Phase 8) | `poa/server.py`, `poa/static/` | DONE | — |

## 5. Technology decisions

| Area | Choice | Reason | Rejected alternative |
|---|---|---|---|
| Language / API | Python 3.12, FastAPI, Pydantic v2 | Mature Anthropic SDK, Pydantic schemas double as structured-output schemas | .NET (target repos are .NET, but the orchestration tooling is stronger in Python) |
| DB | SQLite locally, PostgreSQL 16 shared (SQLAlchemy 2 Core) | Same code on both; durable state and JSON documents | MongoDB |
| Durable workflow | Own engine on Postgres | Small, auditable, no extra infrastructure | Temporal / Celery+Redis (heavier; revisit at P3 if scale demands) |
| LLM | Claude API, `claude-opus-5-5`, structured outputs | Default per platform guidance; schema-enforced output | Free-text parsing of model output |
| Executors | Claude Agent SDK in git worktrees | Batteries-included coding agent, self-hosted, permission hooks | Managed Agents (see D3) |
| UI | React + Vite + TypeScript | Common team stack | Server-rendered templates |
| Retrieval | Postgres full-text first; pgvector later | Cheap, no new infrastructure | Separate vector DB |

---

## 6. Risks (architecture level — full register in Deliverable 10)

| Risk | Impact | Mitigation |
|---|---|---|
| Scope: MP is enterprise-scale; hackathon time is short | Nothing finished end-to-end | Vertical slice first (P0/P1); every phase demo-able |
| Executor agents arrive late or with incompatible output | Orchestration cannot be exercised end-to-end | Strict `AgentResult` schema checked on intake; `claude-standin` + handoff adapter for testing now |
| Executor agents editing real repos | Damage / data loss | Worktrees on throwaway branches, scope-of-diff check, no push without approval, read-only DB |
| Verifier shares blind spots with executor (same model family) | False success | Deterministic L1 dominates; verifier gets a fresh context and criteria, not the executor's reasoning; false-success rate tracked in evals |
| Prompt injection via BRDs/transcripts | Malicious tasks | Analyst has no tools; verbatim-quote rule; policy floor on risky task types |
| LLM cost of Opus everywhere | Budget overrun | Per-requirement cost cap; caching; eval-driven decision on cheaper tiers per role |
| Home-directory git repo | Accidental commit of personal files | `git init` in project folder before first commit |

---

## 7. Decisions needed from you (MP §28 Step 5)

| # | Decision | Recommendation |
|---|---|---|
| **D1** | Which real project(s) should POA target first (for evaluation and the demo)? | One .NET + SQL Server repo (e.g. `TLEDMS`) plus `JobAgent` (Python). |
| **D2** | UIG relationship. | **Decided: standalone, no UIG.** |
| **D3** | Executor harness. | **Decided: executors are built by other teams;** POA provides manifest, contract and result schemas. |
| **D4** | What is "Mochi"? (and confirm "Granula" = Granola) | — |
| **D5** | Default approval policy for the demo. | "Autonomous for low risk; approval for medium/high", and **always** approval before push/merge. |
| **D6** | `git init` in `Aideathon Agent/`. | **Done.** |

---

## 8. Next phases (preview — full roadmap is Deliverable 7)

| Phase | Output | Exit criterion |
|---|---|---|
| 2 Data model & contracts | SQLAlchemy models, Alembic migration, Pydantic contracts, transition table + tests | Contract tests and state-machine tests green |
| 3 Requirement intelligence | Intake, normalizer, Analyst, validator | 10 eval BRDs: every requirement has a valid source anchor |
| 4 Project intelligence | Project scanner, SQL Server schema reader, gap/impact | Gap classifications on eval set carry resolvable evidence |
| 5 Planning & orchestration | Planner, DAG validator, router, engine, 2 executor agents | One requirement runs end-to-end to `COMPLETED` in a worktree |
| 6 Verification & recovery | L1–L4, recovery table | Injected failure is detected, retried with feedback, verified |
| 7 Knowledge | Provenance-gated store, retrieval | Inferred items are never served as authoritative |
| 8 UI | Console: requirement → plan → live DAG → verification → report | Demo walkthrough |
| 9 Testing & evaluation | Full eval set, metrics | False-success rate measured and reported |
