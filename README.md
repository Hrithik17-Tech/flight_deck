# FlightDeck

**One deck where people decide and agents never sleep.**

FlightDeck is the demo of the one application TeamLease EdTech would use to run its agentic SDLC
("Pipelines That Never Sleep", Delulu Solutions, TLE AIdeathon 2026). Today it works *alongside*
TDRF and JIRA; on the roadmap it absorbs them until the whole lifecycle lives in one app.

The name follows the Blueprint: **Flight Control** is the rules engine that routes every hand-off,
agents **read back** every instruction like pilots, every request has a **case file** and every
action goes into a **black box**. FlightDeck is where the people sit: they see everything, decide at
every gate and can pause anything.

> Everything runs in the browser on **made-up demo data**. No real request, person or system is
> touched. Money and capacity figures come from the Idea Pitch and the jury response and are
> **estimates (\*)** until the baseline is validated.

## Run it

```bash
npm install
npm run dev          # http://localhost:5180
npm test             # unit + store tests (Vitest)
npm run coverage     # coverage for the domain engine and store
npm run build        # ONE self-contained file: dist/index.html (double-click it, works offline)
npm run e2e          # end-to-end tests in your installed Chrome (run npm run build first)
```

Requires Node 20+. The production build inlines fonts, code and styles into a single HTML file,
so it can be copied to the presentation laptop and opened without a server or internet.

### Radar agents in Open WebUI

The Opportunity Radar's AI steps are done by four agents in TLE's Open WebUI: Market Scout, Fit & Size,
Proposal and Win/Loss (defined in `src/data/radarAgents.json`). Flight Control's steps use no AI.

1. Copy `.env.example` to `.env` and fill in `OPENWEBUI_BASE_URL` and `OPENWEBUI_API_KEY`. `.env` is git-ignored.
2. `npm run agents:sync` creates or updates the four agents (private to the key's owner) and checks each one answers.
   `npm run agents:check` only checks.
3. `npm run dev` or `npm run preview`, then test a Radar automation: the agent's reply appears under the run.

The browser never holds the key. It calls `/owui` on FlightDeck's own server, and the relay in
`openwebui-relay.ts` adds the key only for requests from this computer and FlightDeck's own page, to the four
Radar agents, as one short question. Opened as a plain file (`dist/index.html`), there is no relay: the Radar
says its agents are not connected and runs show their sample text. Agents only suggest: their replies are
shown to people and never post, send or switch anything on.

**Project memory.** Before Fit & Size sizes a card or Proposal drafts one, Flight Control asks the team's
project memory (a code knowledge graph of TLE's projects, over MCP) what the platform already has that the idea
could reuse. The answer goes into the agent's job as a `<memory>` block, fenced as outside data. Market Scout
and Win/Loss don't use it. Put `PROJECT_MEMORY_URL` and `PROJECT_MEMORY_KEY` in `.env` (use the Coding agent's
key for now). The page sends only the agent and its idea cards to `/memory/ask`; the relay asks project
memory's expert (`ask_project`) the agent's fixed question from `radarAgents.json`, so the page can never ask
anything else. Without these settings, or if project memory doesn't answer, the agent still runs, from the
card alone, and the run says so.

### Handy links for the demo

Add options to the address (before the `#`):

| Option | Example | Effect |
|---|---|---|
| `as` | `?as=kabir` | Start as a persona (asha, rohan, kabir, farah, ishita, vikram, rajiv, neha, sam, imran, meera) |
| `era` | `?era=scale` | Start in a roadmap phase: `pilot`, `scale`, `company`, `unified` |
| `theme` | `?theme=night` | `day`, `night` or `auto` |
| `depth` | `?depth=expert` | `simple` (plain words) or `expert` (IDs, readbacks, SQL, models, tokens) |
| `reset` | `?reset=1` | Fresh scenario, ignoring the saved demo |

Example: `dist/index.html?as=rohan&theme=night#/approvals`

## The 10-minute jury demo

1. **The story** (`/welcome`). The crew map plays on its own: Flight Control in the middle,
   agents in walled lanes, messages flowing as hand-off → readback → confirm. Pick a seat.
2. **Morning list as the product owner** (Rohan, `/approvals`). TDRF-1051 waits at H1 with a likely
   duplicate the agent found overnight; TDRF-1042 waits at H2 with a BRD, a clickable mockup and
   hidden tests already written. Approve the business side: the tech lead still has to sign.
3. **Ask in plain words** (Asha, `/requests/new`). Write three needs in one message with a phone
   number. The PII Shield removes it before anything is stored; Intake finds one new need, one that
   already exists and one already requested. Pick what to take up (H0).
4. **Build with an agent** (Kabir, `/requests/r-1036`). `/agent build` → the Coding agent reads back
   its plan → `/confirm`. Then open TDRF-1023 and try to approve your own pull request: blocked.
5. **Walls** (Ishita, QA). Open a case file: the hidden acceptance tests are visible to QA. Switch to
   Kabir: the same artifact is behind a wall. The project graph applies the same wall.
6. **Who says yes** (`/rules` → Impact calculator). Score the jury's three examples: an index in UAT
   is L2, a production rollback L3, dropping a student column in production L4 (two owner keys).
7. **Automations** (Farah, `/automations`). Press *New automation*: when a scan finds a HIGH issue, the AWS DevOps
   agent drafts a fix branch and tells the developer. Save it (a dry run), press *Dry run*, then *Switch on*. Try a
   production rollback with *Do it, then tell*: the tech lead is refused; switch to Vikram and it is allowed.
8. **Money** (Neha, `/budgets`). Admissions is at 86% of its AI budget in admission season and asked
   for a top-up. Approve it, set Operations' budget, see the forecast move.
9. **Crew and subagents** (Sam, `/crew`, `/crew/subagents`, `/hangar`). Shared vs exclusive
   subagents; try to give the Hidden Test Writer to the Coding agent (the wall holds); build a new
   agent or import a team's agent card.
10. **What our developers built** (`/team`). Five real builds, their true status (POA live but blocked by an empty model account, the Architecture Agent a working demo, the Context Agent built, the Build Agent design only), which Blueprint roles they already cover, and 16 conflicts with FlightDeck's recommended answer. Then switch to Farah: the team's Architecture Agent is interviewing her on TDRF-1065 in the morning list.
11. **Memory** (`/memory`). Ask the graph what else writes `lead_activities.due_at` before anyone
   changes it; play "Code merge" and "Indexing fails" to see how the graph stays honest.
12. **Skip the night** (top bar). 6 PM → 9 AM in seconds: agents keep working, every decision still
    waits for a person, and the morning report shows what happened. Finish on `/roadmap`: from
    connected to TDRF and JIRA to one app, and the gaps this version fills.

The trophy in the top bar lists **missions** for each role: short tasks that land on these points.

## What is inside

| Area | Route | What people can do | Who sees it |
|---|---|---|---|
| Welcome | `/welcome` | The 60-second story, key numbers, pick a persona | Everyone |
| Home | `/` | Role-aware day: waiting for you, while you were away, live work, next mission | Everyone |
| Requests | `/requests`, `/requests/new`, `/requests/:id` | Departures board, plain-words capture with PII Shield, the case file with readbacks, artifacts behind walls, traceability | Everyone (walls decide what is inside) |
| Approvals | `/approvals` | Morning list: H0–H6 gates, agent questions, `/confirm`, L2–L4 keys, top-ups, lessons | Everyone (only your decisions) |
| Crew | `/crew`, `/crew/agents/:id`, `/crew/subagents` | Crew map, agent character sheets, shared and exclusive subagents, what they share | Everyone |
| Team agents | `/team` | What the developers built (POA, its UI/UX Design Agent, the Architecture Agent, the Repo Agent Relay's Context and Build agents): real status, where each fits, coverage of the Blueprint roles, conflicts to settle with recommended answers | Builders and people who run agents: developer, tech lead, Head of Tech, pipeline owner, security |
| Hangar | `/hangar`, `/hangar/import` | Build an agent step by step, import a team's agent card | Pipeline owner |
| Memory | `/memory` | The project knowledge graph: explorer, gateway questions, update simulator, table cards, lessons | Everyone who works across requests (not requester, finance) |
| Budgets | `/budgets` | Department AI budgets, forecasts, top-ups, agent ceilings, who pays | Anyone with *See AI spend*: PO, tech lead, manager, Head of Tech, finance, pipeline owner, cloud |
| Rules | `/rules` | Who can do what, walls, L0–L4 ladder, impact calculator, command catalogue | Everyone who approves beyond their own requests (not requester) |
| Automations | `/automations` | Write “when this happens, do that” rules: pick a trigger, a scope, one catalogue action (the agent that owns it does it), how it runs, who hears; dry run first, then switch on; see who may create which kind | Anyone with *Create automations*: developer, tech lead, QA, manager, Head of Tech, pipeline owner, Security, Cloud |
| Controls | `/controls` | Self-heal switches per project and environment, pause any agent, breach drill | Anyone who can flip switches or pause agents: tech lead, manager, Head of Tech, pipeline owner, security, cloud |
| Black box | `/audit` | Every action, filterable, with safeguard evidence and CSV export | Anyone with *Read the black box*: tech lead, manager, Head of Tech, finance, pipeline owner, security, cloud |
| Scoreboard | `/scoreboard` | Before → now → target, value and ROI, leaderboards (teams, never individuals) | PO, tech lead, manager, Head of Tech, finance, pipeline owner |
| Roadmap | `/roadmap` | Phases 1–4, SDLC coverage, retiring TDRF and JIRA, Work Discovery, gaps filled | PO, tech lead, manager, Head of Tech, pipeline owner |

Each seat sees only its own screens in the sidebar; the rules live in `src/domain/screens.ts` and follow the
permission matrix, so turning on a permission in **Rules → Who can do what** adds the screen to that role's menu.
Opening another seat's screen by link shows whose screen it is, with a one-click seat switch. Missions skip
screens a seat can't open.

**Simple / Expert** (top bar). The two views are for different people:

- **Simple** is for people who are not technical, and should feel calm. Home says in one line what needs you
  (“2 things need you today. Everything else is moving on its own.”), shows at most two big to-do cards with one
  button each, the agents at work and your requests as a short list with a status pill. The menu shows the everyday
  screens plus the one or two your role lives in; the rest sit under **More screens**. The top bar drops the demo
  speed controls. Each screen's **How to use this page** guide opens on your first visit, then shrinks to a link.
  Gate and level codes become plain words (“Try it out”, “Ask the manager”), a request shows five milestones instead
  of fifteen steps, and extra detail (the live floor, the full message record, documents, leaderboards, rule lists)
  is folded behind one “Show” line. Tech is one click away (“Show the tech”).
- **Expert** is everything at once: an **Under the hood** panel on every screen (runs on, data, messages, rules
  enforced in the real build), all codes and IDs, every panel open, message fields, readbacks, the gateway's SQL,
  agent cards, graph IDs and each automation's rule as YAML.

## How it works

```
src/
  domain/        pure TypeScript, unit tested (no React)
    types.ts     the model: personas, roles, lanes, agents, subagents, requests, commands, budgets…
    pipeline.ts  15 steps = the Blueprint's 12 stages with 7 human gates (H0–H6)
    levels.ts    approval by command impact: 5 factors → L0–L4 (+ floors, owner list, switches)
    roles.ts     permissions per role, Chinese walls (locked cells), who may see which artifact
    budget.ts    department budgets, forecasts, policies at 100%, agent ceilings, value maths
    crew.ts      subagent sharing vs walls, trust ranks, agent lifecycle
    graph/       project knowledge graph: 14 node and 14 edge types, wall-aware queries, context packs
    agentCard.ts the agent-card schema (zod) and import
    missions.ts  guided missions per role
    engine/      the simulation: tick (agents work 24×7, people 9–6), gates, approvals, capture, actions
  data/          the demo scenario per roadmap phase (9 scripted requests + background traffic)
  store/         zustand store: runs domain actions as the current persona, missions, clock, saving
  ui/ components/ layout/   design system, shared widgets, app shell
  features/      one folder per screen area
```

- React 18, TypeScript, Vite, Tailwind CSS v4 (theme tokens as CSS variables for Day and Night),
  framer-motion, lucide icons, d3-force for the graph layout, zod for agent cards.
- Colours for lanes and departments use a colour-blind-checked palette; identity is never colour alone.
- Hash routing and a single-file build, so it runs from a double-clicked file.

## Rules modelled (from the Blueprint, the jury response and the KG architecture)

- **Flight Control** routes every hand-off; agents never talk to each other. Every hand-off gets a
  structured **readback** and a confirm; unclear work becomes an **UNABLE** question to a named person.
- **Seven human gates** H0–H6; nobody approves their own work; colleagues sign background gates in
  office hours, the scripted requests wait for you.
- **Approval by impact** L0–L4 (cashier → manager → owner); L4 needs two or three keys; requests
  escalate one level when nobody answers in time.
- **Walls** between business, build, test and UAT: hidden tests, builder prompts and code are shown
  or hidden by role, and the project graph applies the same walls.
- **Budgets**: requests are charged to the department that raised them; ceilings per agent per day.
- **Memory**: working memory, the case file and the long-term project graph + approved lessons.
- **Automations**: Flight Control watches the trigger (no AI), the agent that owns the catalogue command acts after
  its readback, Messenger tells people on Google Chat, the black box keeps every run. The level comes from the
  catalogue; L4 is never automated; “do it, then tell” needs the environment's switch permission (production: manager
  or Head of Technology); every new automation starts as a dry run; each has a daily cap.

## Gaps this version fills

1. **Who pays for AI, and what happens at 100%**: department budgets with charge-back, alerts at
   50/80/100%, a policy per department, urgent work continues, ₹1,000 per agent per day ceiling.
2. **Level floors**: personal data and spend over ₹10,000 are listed under L3 by the jury but score 2
   on the factors; the catalogue adds an L3 floor.
3. **Subagents vs walls**: subagents hold no memory; only wall-safe subagents cross lanes.
4. **Walls in the project graph**: hidden acceptance tests never reach the build lane's context pack.
5. **Agent lifecycle and rollback**: Draft → Trial → Shadow → Live; every agent change is a version.
6. **One agent-card format** for every team's agent (see [AGENT_CARDS.md](AGENT_CARDS.md)).
7. **One model adapter**: the Blueprint names Bedrock, the KG architecture a third-party AI API;
   FlightDeck routes both through `ask_ai()` and keeps code and personal data on Bedrock India.
8. **Retiring TDRF and JIRA** without a big bang: Connect → Co-pilot → Own the record → Retire,
   with exit criteria; old keys keep opening the right case file.
9. **UAT lane in Phase 1**: a UAT guide writer passes plain "how to check it" guides across the wall.
10. **Training every role**: missions and a Simple/Expert switch.
11. **People can add automations**: the Blueprint had five fixed self-heal switches. Automations let a named person
    add a rule, with the same levels, walls and budgets, a dry run first and a daily cap (`src/domain/automations.ts`).

From the developers' own agent pages (see `/team` for the full list with quotes):

12. **One hub**: POA has its own orchestrator; it runs inside Flight Control as the plan-and-verify engine.
13. **Data residency**: POA runs on Vercel with OpenAI and the Architecture Agent on a personal Claude Code login; in the pipeline both go through `ask_ai()` to Claude on Bedrock India.
14. **Provider outages**: POA stopped on `429 insufficient_quota`; FlightDeck budgets each provider and fails over.
15. **Names**: POA's verification levels L1–L4 become V1–V4, so L0–L4 always means who says yes.
16. **One standards registry** for the Architecture Agent's 62 mandatory standards and the DevOps 18-item checklist.
17. **Branch names and hand-offs**: the Build Agent uses `feature/<jira-key>-…` and starts on `/agent build` + `/confirm`, never on a direct hand-off.
18. **One memory gateway**: the PostgreSQL graph is the source of truth; the Context Agent's `repo-context.md` is a proposed summary.
19. **POA manifests import directly** in the Hangar (pasted secrets are refused).

## Agent cards from the team

The team's builds are already on the floor: their cards are in [agent-cards/team](agent-cards/team), every seeded agent's card in
[agent-cards/crew](agent-cards/crew), and the sources they were made from in [agent-cards/sources](agent-cards/sources)
(POA Handbook, Repo Agent Relay, Architecture Agent). `npx vite-node scripts/export-cards.ts` regenerates the cards.
POA's TOML manifests import as they are: see [agent-cards/poa-manifest.example.toml](agent-cards/poa-manifest.example.toml).

Each bot whisperer describes their agent in one card. See [AGENT_CARDS.md](AGENT_CARDS.md) and
[agent-cards/template.json](agent-cards/template.json); import it in **Hangar → Import a card**.

## From demo to real

1. Replace the simulation with events from TDRF, JIRA, CodeCommit, CI/CD and the agent runtime,
   mapped onto the same types (`RequestItem`, `CaseMessage`, `CommandRequest`, `AuditEntry`).
2. Flight Control on Step Functions owns the state; FlightDeck reads it through the memory gateway.
3. Sign-in with roles from the directory; the permission matrix becomes the source of truth.
4. Budgets read real token and AWS costs; ceilings and caps are enforced in Flight Control.
5. Keep the pilot fence: screens, APIs and queries only; no new tables or columns.
