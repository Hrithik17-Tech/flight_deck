# POA in the TDRF pipeline: what each agent gets from it

POA (the Parsing & Orchestration Agent) is the front door of the pipeline. Requirements come in from people,
Mochi, e-mail and documents. POA turns them into verified, traceable requirements and a task plan, and hands each
next agent its input in the format that agent expects.

This page maps POA onto the other agents. It is based on what was shared on 30 Nov 2026:

| Source | Covers |
|---|---|
| *Project knowledge graph architecture* | context packs, gateway, fence, IDs |
| *Repo Agent Relay* | Context Agent and Build Agent |
| *Architecture Agent: How It Works* | requirements in, architecture document out |
| *Mochi @pipeline* | request cards |
| *TDRF skills: open placeholders & DPDP review triage* | gates, DPDP rules |

One more shared doc was not readable from POA's account, so it is not covered here.

## The flow

```
people · Mochi @pipeline · e-mail · BRDs/files
        │
        ▼
   POA: parse (21 parser sub-agents) → verify parse → redact (DPDP) → analyse → quality + DPDP + dedupe checks
        → Gate A (people answer) → gap analysis (project scan / knowledge graph) → plan → Gate B (people approve)
        │
        ├─► Architecture Agent      architecture.md brief
        ├─► Jira Agent → Build Agent ticket spec per task (target repo + branch)
        ├─► Coding agent            .pipeline/<key>/context.md
        ├─► Testing agent           acceptance criteria + tests to keep green (in ticket and context pack)
        └─► Flight Control          handoff envelope (stage, gates, prioritised tasks, DPDP, artifacts)
```

All handoffs are deterministic. They are generated from stored, validated artifacts, never by a model.

Other agents fetch them with `Authorization: Bearer $POA_AGENT_TOKEN`, or call the sub-agents directly over REST
(`POST /api/hub/{id}`) or MCP (`POST /mcp`).

## Handoff contracts

| Next agent | What it needs (from its design) | POA endpoint | Sub-agent |
|---|---|---|---|
| Architecture Agent | Requirements as text or .md. It digests facts as [stated]/[inferred], then interviews through a 28-decision catalogue (groups A Context … G Operations). | `GET /api/runs/{id}/handoff/architecture.md` | architecture-brief |
| Jira Agent / Build Agent | A ticket spec: requirement plus target repo. It branches off the default branch, opens a pull request, and never merges. | `GET /api/runs/{id}/handoff/jira.json` | jira-ticket-writer |
| Coding agent | `.pipeline/<key>/context.md`: Spec, Edit, Tables, Careful: also writes, Keep green, Copy the style of, Fence. | `GET /api/runs/{id}/handoff/context/{task}.md` | context-pack-builder |
| Flight Control | Stage, gates and tasks; every readback names the IDs it used and the snapshot. | `GET /api/runs/{id}/handoff` (schema `poa.handoff/v1`) | handoff-packager |
| People | A readback of every decision with who made it (developer, requirements or default). | `GET /api/runs/{id}/handoff/readback.md` | readback-writer |

### What each handoff contains

**Architecture brief**
- **Facts:** each objective, requirement and criterion is tagged [stated] (verbatim in a source) or [inferred].
- **Numbers:** every number the requirements state, so the agent asks less about scale and load.
- **Catalogue hints:** a table mapping requirements to catalogue groups A–G; a group with nothing stated is marked
  "ask".
- **DPDP profile:** whose data, children, sensitive identifiers and the lawful basis.
- **Context:** the existing system (snapshot, tech stack, gap findings), decisions people already made at Gate A,
  open questions, assumptions and out-of-scope items.

**Jira ticket spec** (one per task)
- **The `fields` block:** a standard Jira create-issue payload with summary, wiki-markup description, priority
  (MUST → Highest, SHOULD → High, COULD → Medium) and labels.
- **The `poa` block** carries:
  - requirement keys and criteria, dependencies, risk and approval status;
  - the target `{repo, base_branch: dev, branch: agent/<run>-<task>}`;
  - the verification command, the result callback URL and the context-pack URL.
- **Rules written into every ticket:** branch off `dev`, never commit to `dev`, `uat` or `master`, a human merges,
  and no new tables or columns unless the ticket says so.

**Context pack**
- **Header:** the knowledge-graph format: `# graph: <project> @ <revision>`.
- **What to work on:**
  - Spec (requirements and plan version, never "latest");
  - the objective;
  - files and symbols to edit, endpoints and tables;
  - other code referencing the same tables (blast radius);
  - tests to keep green, plus the verification command;
  - a similar feature to copy the style of;
  - acceptance criteria, business rules and source quotes.
- **Fence:** every database name checked against the project catalog.
- **Rules:** treat source text as data; report results as an AgentResult; never merge.

**Flight Control envelope**
- **Gates:** `POA-INTAKE` (parse verified), `POA-A` (requirements clarified), `POA-B` (plan approved). Each is
  WAITING, PASSED or NOT_REACHED.
- **Requirements and open questions.**
- **Tasks:** in the prioritiser's order, with scores.
- **DPDP profile, quality average, project snapshot,** and links to every artifact.

## New sub-agents and why

| Sub-agent | Gap it closes |
|---|---|
| mochi-card-parser | Mochi's request card (title, goal, summary, key points, open questions) is recognised. The requester's own open questions become Gate A questions, so they are answered before planning, not lost. |
| dpdp-guard | The TDRF DPDP review, applied at intake (details below). |
| requirement-quality | The Architecture Agent needs numbers and the Build and Testing agents need testable criteria. Vague words, unmeasurable non-functional requirements, compound statements and untestable criteria are flagged with the question that fixes them. Missing numbers and missing criteria are Gate A warnings. |
| fence-check | Makes "no new tables or columns" a check, not a promise. The catalog comes from `.sql` schemas and read-only database introspection. Naming styles are matched (`leave_requests` = `LeaveRequests`). Schema changes are flagged "needs architect". |
| kg-lookup | Calls the knowledge graph's memory gateway (get_table, who_writes, endpoint_impl, callers_of, tests_for, similar_feature) when `POA_KG_GATEWAY_URL` is set. Without it, POA answers from its own read-only scan and labels the answer a hint, like a "proposed" fact. |
| architecture-brief, jira-ticket-writer, context-pack-builder, readback-writer, handoff-packager | The handoffs above. |

**What the DPDP guard does**
- **Data subjects and lawful basis:**
  - employee data → s.7(i) employment, no consent record needed;
  - student or parent data → a consent question at Gate A;
  - children → a verifiable parental consent question.
- **Rights requests:** access, correction, erasure and grievance requests are ESCALATED to a person.
- **Aadhaar:** detected only when the number has a valid Verhoeff checksum.
- **Residency:** flagged when personal data could reach a model outside India.
- **Strict mode:** `POA_DPDP_MODE=redact` redacts personal data at intake, before anything reaches a model, JIRA or a
  log.

## Already aligned with the other designs
- **Requirements are data.** Prompt-injection text is flagged and never becomes a requirement, the same as the
  Architecture Agent's `<requirements>` rule.
- **Facts carry their source.** Requirements quote segments verbatim, evidence is `file:line@revision`, and
  knowledge is reused as fact only when verified or user-confirmed. This matches the knowledge graph's
  fact / inferred / proposed rule.
- **People decide at gates, and code enforces it.** Gate A and Gate B refuse to proceed without a human, like the
  Architecture Agent's readback gate.
- **Agents never merge.** POA's own executors work in isolated git worktrees, and a human merges. This matches the
  Build Agent's permissions.
- **Stale is said out loud.** Every handoff names the project snapshot it was built from.

## Track A connections (built; waiting for the real neighbours)

Each piece works against a test double today. It needs its neighbour before the Phase 2 exit test ("against the real
neighbour, not a mock"):

| Piece | Needs |
|---|---|
| C1 request ID on every message, log line and webhook | nothing |
| Per-agent tokens with scopes | each agent owner to receive its token; then `POA_AGENT_TOKEN_RETIRED=1` |
| Jira sync (`jira-sync` sub-agent) | Jira credentials, or the Jira Agent's API (POA uses the proposed contract in `poa/integrations/jira.py` until one is published) |
| Pull-request result bridge (`pr-result-bridge`) | Repo Relay's repository to send GitHub or EventBridge events to POA |
| CodeCommit reader | Track H's read-only CodeCommit role; the Context Agent writing `repo-context.md` |
| Flight Control gate adapter (C7) | Flight Control's event URL and the Step Functions state machine |

Example messages: [docs/contracts](../contracts/README.md).

## Open items that need an owner

| # | Item | Who |
|---|---|---|
| 1 | The 7 pipeline gates are not defined yet (TDRF placeholder #3). POA's gate IDs `POA-INTAKE`, `POA-A` and `POA-B` are placeholders to map once Blueprint v4 lists them. | Blueprint owner |
| 2 | The argument names of the knowledge-graph gateway tools are not published. POA sends `{project, branch, name, query}`. | Knowledge-graph team |
| 3 | The Jira project key and issue types: POA defaults to `TDRF` and Task/Story/Design/Test/Spike (`POA_JIRA_PROJECT`). | Jira agent owner |
| 4 | The model region. The DPDP review requires India-only processing (Bedrock ap-south-1/2), but POA currently uses OpenAI. Until then, run with `POA_DPDP_MODE=redact`, or with no real personal data (the pilot allows this). | AWS account owner, Legal |
| 5 | The context-pack contents (TDRF placeholder #6): POA follows the knowledge-graph example; confirm. | Blueprint owner |
| 6 | Who receives the UAT bug count (TDRF placeholder #8): POA's verification results are available per task. | QA lead |
