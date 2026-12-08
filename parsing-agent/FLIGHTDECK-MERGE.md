# Merging POA into FlightDeck

This branch (`parsing-agent`) adds everything the POA team has built so far, under `parsing-agent/`, with its git
history. Nothing outside this folder has changed. This page explains what the folder contains and proposes how to
merge it with FlightDeck.

## 1. What is in `parsing-agent/`

| Agent or part | Folder | State |
|---|---|---|
| **POA**: Parsing & Orchestration Agent. It parses a request in any format, writes requirements with verbatim quotes, runs a gap analysis against the code, plans the tasks and routes them to agents. It also runs the team pipeline, detects stuck or looping agents, and holds code locks. | `poa/` | Live: https://poa-control-room.vercel.app |
| POA's sub-agents: parsers per format, requirement analyst, gap analyst, planner, verifiers, design | `poa/skills/`, `poa/planning/`, `poa/verification/` | Live, inside POA |
| UI/UX Design Agent | `poa/design/`, `agents/uiux-design.toml` | Live, inside POA |
| Team pipeline: the `poa.msg/v1` messages, monitor, commands and code locks | `poa/flow/` | Live |
| Connectors to the Memory, TDRF, Architecture and Jira agents | `poa/flow/*`, `docs/contracts/` | Live. The other agents are owned by their builders. |
| **Coding agent**: takes the Git agent's branch, codes to the architecture in a Docker sandbox, proves the change with the repository's tests, pushes, and hands it to testing | `coding_agent/` | Code built and tested (one real-model run); not hosted yet |
| POA control room UI (plain HTML and JS) | `poa/static/` | Live |
| Contracts for the other agents' builders | `docs/contracts/how-to-connect-to-poa.md` and its siblings | Current |
| Tests: 201, all passing | `tests/` | |

To run POA locally:

```bash
cd parsing-agent
python -m venv .venv && .venv/Scripts/pip install -e .[dev]
poa serve
```

To run the tests: `pytest`.

## 2. What the two apps are today

| | FlightDeck | POA |
|---|---|---|
| Purpose | The front end people use: personas, roles, gates H0–H6, levels L0–L4, budgets, automations, crew, memory | The engine behind it: real parsing, planning, agent messaging, monitoring, verification |
| Data | Made up, simulated in the browser (`src/domain/engine/tick.ts`) | Real: Postgres (Neon), real requests, real agent messages |
| Stack | React 18, TypeScript, Vite, Tailwind, zustand; builds to one HTML file | Python, FastAPI, SQLAlchemy; Vercel |
| Strength | Very clear UX for non-technical users: Simple and Expert views, a "Right now" panel, journey milestones, a "How to use this page" guide on each screen | Correctness: evidence for every claim, deterministic checks, idempotent messages, code locks |

The two fit together without forcing. FlightDeck's **Flight Control** is what POA already does: it routes every
hand-off, agents read work back, and people decide at the gates. POA already has a Flight Control endpoint
(`POST /api/integrations/flight-control/gates`).

**Recommendation:** FlightDeck becomes the one front end, and POA is its real Flight Control. Keep FlightDeck's
demo mode for the jury, and add a **Live** mode that reads and writes POA.

## 3. Screen by screen

| FlightDeck screen | What it shows in Live mode | POA source |
|---|---|---|
| Requests board (`/requests`) | Real requests, their stage and who they wait on | `GET /api/runs`, `GET /api/flow/summary` |
| Request page (`/requests/:id`) | Journey, Right now, agents, tasks, documents | `GET /api/runs/{id}/flow`, `GET /api/runs/{id}` |
| New request (`/requests/new`) | Real intake in any format. The PII Shield uses POA's redaction. | `POST /api/runs` (files and text), `POST /api/intake` |
| Approvals (`/approvals`) | The real questions and decisions for the signed-in person: scope, project, plan approval, agents' questions | `GET /api/flow/asks`, `POST /api/runs/{id}/asks/{ask}/answer`, `POST /api/runs/{id}/approve`, `POST /api/runs/{id}/reject` |
| Documents and proof | Requirements, gap evidence (file:line), plan, architecture, designs, Jira tickets | `/api/runs/{id}/report`, `/handoff/architecture.md`, `/designs`, `/handoff/jira.json` |
| Crew and Team agents (`/crew`, `/team`) | Which agents are connected, their state and last message. This replaces the hand-written status in `src/domain/teamAgents.ts`, which is out of date: POA is no longer blocked, and the Build (coding) agent now exists as code. | `GET /api/flow/agents`, `GET /api/agents`, `GET /api/subagents` |
| Controls (`/controls`) | Pause, resume, retry or cancel a request or an agent | `POST /api/runs/{id}/flow/command`, `/cancel`, `/resume` |
| Black box (`/audit`) | Every event and every agent message | `GET /api/runs/{id}/events`, `/flow` messages, `GET /api/llm-calls` |
| Problems (new in FlightDeck) | POA's incidents: an agent not answering, refused messages, loops | `GET /api/flow/incidents`, `POST /api/flow/incidents/{id}/resolve` |
| Budgets (`/budgets`) | Real AI spend per request and per agent: POA's own calls plus the coding agent's cost from its `CODED` hand-off | `GET /api/llm-calls`, `GET /api/overview` |
| Memory (`/memory`) | The Memory agent's answers for a request. The graph explorer stays a demo until the Memory agent exposes a query API. | `GET /api/knowledge`, the gap evidence in `/flow` |
| Rules, Automations, Scoreboard, Roadmap | These stay FlightDeck-only. POA has no matching data yet. | |

## 4. Stages

FlightDeck has 15 steps with gates H0–H6. POA's team pipeline has 14 stages. They line up as follows:

| FlightDeck step | POA stage (status or `pipeline_stage`) | Owner in the real pipeline |
|---|---|---|
| `intake` | `RECEIVED`: `CREATED`, `INTAKE_DONE` | POA |
| `h0` Requester picks | `UNDERSTOOD`, then `AWAITING_REQUESTER` (scope), giving `SCOPE_CONFIRMED` | Requester answers POA |
| `research` | `PROJECT_CONFIRMED`, `MEMORY_CHECKED` (gap analysis) | POA and the Memory agent |
| `h1` Triage | Plan approval: `AWAITING_PLAN_APPROVAL`, then `PLAN_APPROVED` and `PLANNED` | Product owner |
| `spec` | `TDRF_CREATED`, `ARCH_DRAFTED`, plus POA's UI/UX designs | TDRF agent, Architecture agent, Design agent |
| `h2` Approve and push to JIRA | `ARCH_APPROVED` (the readback a person approves), then `JIRA_CREATED` (a person says yes per ticket) | Architect and tech lead; Jira agent |
| `branch` | `BRANCHED` | Git agent |
| `h3`, `build` | `CODED` (Way B is the coding agent; Way A is a developer pushing to the same branch) | Coding agent |
| `h4` Review and merge | Not in POA yet: the pull request review on GitHub | Reviewer |
| `test`, `h5` | `TESTED`; `REWORK` goes back to coding (at most twice) | Testing agent, QA |
| `h6`, `release`, `close` | `DELIVERED` | Handoff agent, manager |

In Live mode, FlightDeck shows its own step names and works out the step from POA's stage with this table. POA
does not need to change.

## 5. How to connect them

1. **Same origin.** POA serves FlightDeck's single-file build, for example at `/deck`. FlightDeck then calls
   `/api/...` with POA's login cookie: no CORS, and no tokens in the browser. FlightDeck's single-file build makes
   this easy.
2. **A data adapter** in FlightDeck at `src/live/`:
   - `poaClient.ts`: typed fetch calls for the endpoints above.
   - `mapRun.ts`: turns a POA run into FlightDeck's `RequestItem` (key, title, `stepId`, `status`, `messages`,
     `artifacts`, `question`).
   - `liveStore.ts`: polls every 10–20 s and loads the data into the existing zustand store, so the screens do not
     change.
3. **A mode switch** in the top bar: Demo or Live. Demo keeps `tick.ts` and the scenario. Live turns off the
   simulated clock, "Skip the night" and missions.
4. **Writes** go through POA, never directly to agents. Each `StoreActions` entry maps to one call:
   `decideGate` and `answerQuestion` to `/asks/{id}/answer` or `/approve`; `capture` to `POST /api/runs`;
   `hold` and `resume` to `/flow/command`. FlightDeck's rule "agents never talk to each other" holds in this model,
   because POA receives a copy of every agent-to-agent message.
5. **People and roles.** In Live mode the persona comes from POA's login (`GET /api/me`). FlightDeck's role rules
   (`src/domain/roles.ts`) then decide which screens and buttons appear. POA needs a role on each user, a small
   change on our side.

## 6. Decisions for the team

| Question | Recommended answer |
|---|---|
| Which gate model is shown? | FlightDeck's H0–H6, mapped as in section 4. POA keeps its own stages internally. |
| Currency | FlightDeck shows ₹; POA records US$ from the model bills. Convert in FlightDeck and mark the rate. |
| Is the H4 review a pipeline stage? | Yes. The Git agent should report the pull request review as a stage (`REVIEWED`), so POA and FlightDeck show it. |
| Who owns the agent list? | POA's registry (`POA_TEAM_AGENTS`), shown by FlightDeck. Agent cards in `agent-cards/` remain the format for new agents. |
| Where is FlightDeck hosted? | Served by POA, at the same origin. The single file can also stay on the presentation laptop for the demo. |

## 7. Order of work

1. Merge this branch: it adds a folder only, so there are no conflicts.
2. Update the `/team` page facts: POA is live, the Architecture agent is connected through notifications, and the
   Coding agent is built.
3. Build the `src/live/` adapter, read-only first: requests board, request page, crew, problems.
4. Writes: answers and approvals, new request, pause, resume and cancel.
5. Serve FlightDeck from POA and add roles to POA users.
6. Retire POA's own control room UI once FlightDeck covers it. Keep it until then as the admin view.
