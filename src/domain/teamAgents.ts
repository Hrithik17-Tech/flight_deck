/**
 * What the team's developers actually built, from their own agent pages (read 30 Nov – 1 Dec 2026):
 *  - POA Handbook (PDF): the Parsing & Orchestration Agent, its UI/UX Design Agent and sub-agents
 *  - Repo Agent Relay (PDF): the Context Agent (built) and the Build Agent (design only)
 *  - "Architecture Agent — How It Works (for agent builders)" (Claude Doc)
 * FlightDeck shows each build, where it fits the Blueprint, and the conflicts the team must settle.
 * Every claim below is taken from those pages; FlightDeck's recommendations are marked as such.
 */

export type BuildStatus = 'live-blocked' | 'live' | 'demo' | 'built' | 'design';

export const BUILD_STATUS: Record<BuildStatus, { label: string; plain: string }> = {
  'live-blocked': { label: 'Live, blocked', plain: 'Deployed and working, but runs stop on an outside problem.' },
  live: { label: 'Live', plain: 'Deployed and working.' },
  demo: { label: 'Working demo', plain: 'Runs end to end on a laptop; not deployed for others.' },
  built: { label: 'Code built', plain: 'Code written and tested; not deployed yet.' },
  design: { label: 'Design only', plain: 'Designed on paper; no code yet.' },
};

export interface TeamSource {
  title: string;
  kind: 'pdf' | 'doc';
  /** Snapshot kept next to the agent cards. */
  file: string;
  url?: string;
}

export interface TeamBuild {
  id: string;
  name: string;
  /** One plain sentence. */
  what: string;
  status: BuildStatus;
  statusNote: string;
  source: TeamSource;
  /** FlightDeck agent ids this build implements, and how. */
  fills: { agentId: string; how: string }[];
  /** The build's own flow, in order. */
  flow: { step: string; detail: string }[];
  can: string[];
  cannot: string[];
  numbers: { label: string; value: string }[];
  runsOn: { label: string; value: string }[];
  /** Its gates and how FlightDeck maps them onto H0–H6 and L0–L4. */
  gates: { theirs: string; ours: string }[];
  limits: string[];
  ownerDecisions: string[];
}

const POA_SRC: TeamSource = { title: 'POA Handbook', kind: 'pdf', file: 'agent-cards/sources/POA-Handbook.pdf' };
const RELAY_SRC: TeamSource = { title: 'Repo Agent Relay', kind: 'pdf', file: 'agent-cards/sources/Repo-Agent-Relay.pdf' };
const ARCH_SRC: TeamSource = {
  title: 'Architecture Agent — How It Works (for agent builders)',
  kind: 'doc',
  file: 'agent-cards/sources/Architecture-Agent.md',
  url: 'https://claude.ai/artifact/DFSpfrKaL4oXSEsJQfxnTb',
};

const CODING_SRC: TeamSource = { title: 'Coding Agent (POA team)', kind: 'doc', file: 'agent-cards/sources/Coding-Agent.md' };
const HANDOFF_SRC: TeamSource = { title: 'Handoff Agent (POA team)', kind: 'doc', file: 'agent-cards/sources/Handoff-Agent.md' };
const TESTING_SRC: TeamSource = { title: 'Testing Agent (POA team)', kind: 'doc', file: 'agent-cards/sources/Testing-Agent.md' };

export const TEAM_BUILDS: TeamBuild[] = [
  {
    id: 'poa',
    name: 'POA · Parsing & Orchestration Agent',
    what: 'Turns a requirement in any format into a verified plan of work, hands each task to an agent, checks every result itself and asks a person at the points that matter.',
    status: 'live',
    statusNote: 'Live on Vercel with working model calls (OpenAI gpt-4.1-mini). It runs the team pipeline end to end: Memory, Architecture, Jira, Git, Coding, Testing and Handoff agents over poa.msg/v1 (no TDRF agent since 16 Dec), with a monitor, problems and code locks. The OpenAI key allows only small models so far.',
    source: POA_SRC,
    fills: [
      { agentId: 'intake', how: 'Parser sub-agents read BRDs, PDFs, DOCX, transcripts, e-mail, sheets, JSON and images; a parse verifier checks coverage and fidelity.' },
      { agentId: 'requirements', how: 'Requirement analysis with verbatim source quotes, and gap and impact analysis against the code (EXISTING, REUSE, EXTEND, NEW, CONFLICT, UNKNOWN).' },
      { agentId: 'specs', how: 'Plans the work as a task graph; a DAG validator rejects cycles and missing coverage, and design comes before UI build tasks.' },
      { agentId: 'testing', how: 'Verifies results itself: runs the tests in an isolated worktree and compares the real diff with what the agent claims (levels L1–L4 in POA, shown as V1–V4 here).' },
    ],
    flow: [
      { step: 'Intake', detail: 'Parser sub-agent per format; parse verifier; a failure stops for a person.' },
      { step: 'Requirement analysis', detail: 'Requirements with acceptance criteria and verbatim quotes. Gate A stops on contradictions or missing information.' },
      { step: 'Gap and impact', detail: 'Each requirement classified against the code, with file:line@revision evidence that must resolve.' },
      { step: 'Plan', detail: 'Task graph routed to agents by capability. Gate B: plan approval by a person.' },
      { step: 'Contracts and execution', detail: 'Immutable, versioned task contracts; build tasks run in isolated git worktrees.' },
      { step: 'Verification and recovery', detail: 'L1 deterministic, L2 evidence, L3 independent model review, L4 a person. Up to 3 retries with feedback.' },
      { step: 'Done', detail: 'A run report with requirements, decisions, tasks, verification and cost.' },
      { step: 'Team pipeline', detail: 'Hands the plan straight to the Architecture agent, then on to the Jira, Git, Coding, Testing and Handoff agents over poa.msg/v1; a monitor chases silent agents, detects agents waiting on each other and locks code shared by two requests.' },
    ],
    can: [
      'Read requirements in any format and flag text addressed to an AI as prompt injection',
      'Check every model answer against a schema and deterministic checks ("the model proposes; code decides")',
      'Register other teams’ agents with a TOML manifest and route tasks by capability, reliability, cost and latency',
      'Take requests from other teams through a Requester API with signed webhooks',
    ],
    cannot: [
      'Build code on Vercel itself: the coding agent runs on its own Docker host, not hosted yet',
      'Render design images on Vercel (no browser there)',
      'Let a model override a failed deterministic check',
    ],
    numbers: [
      { label: 'Automated tests', value: '201 passing (with the coding agent)' },
      { label: 'Sub-agents', value: '14 in 4 layers' },
      { label: 'Retry limit', value: '3 attempts' },
      { label: 'Policy limits per run', value: '30 tasks · 3 parallel · $5 model spend' },
    ],
    runsOn: [
      { label: 'Hosting', value: 'Vercel (poa-control-room) · local: poa serve' },
      { label: 'Model', value: 'OpenAI gpt-4.1-mini hosted; Anthropic backend available (Opus 5.5 / Haiku 5.5 roles)' },
      { label: 'Store', value: 'Postgres (Neon) hosted · SQLite locally' },
      { label: 'Ways in', value: 'Control Room dashboard · Mochi / Granola / tickets (/api/intake) · Requester API /v1' },
    ],
    gates: [
      { theirs: 'Gate A · clarifications', ours: 'Agent questions (UNABLE) in the morning list, to the PO or requester' },
      { theirs: 'Gate B · plan approval', ours: 'H2 · tech lead approves the plan and spec' },
      { theirs: 'UI design approval', ours: 'H2 · product owner approves the mockup version' },
      { theirs: 'Manual verification (L4)', ours: 'H5 · QA and requester accept in UAT' },
      { theirs: 'Blocked task', ours: 'ESCALATE to the named owner' },
    ],
    limits: ['Hosted model is gpt-4.1-mini: the OpenAI project has no access to gpt-4.1 or gpt-5', 'Previews use project tokens, not real components', 'Git and Testing agents not connected yet'],
    ownerDecisions: ['Enable gpt-5 or gpt-4.1 for the OpenAI project, or switch the hosted backend to Anthropic', 'Rotate the OpenAI key that was shared in chat', 'Host the coding agent (a Docker host and a GitHub token with write access)', 'Create client tokens for more requesting teams'],
  },
  {
    id: 'uiux-design',
    name: 'UI/UX Design Agent (inside POA)',
    what: 'No UI is built until a person approves a specific design version: it proposes an interactive preview, takes change requests and hands the approved version to the coding agent.',
    status: 'live',
    statusNote: 'Live everywhere POA runs, with the modern-saas preview standard; approval is bound to version hashes.',
    source: POA_SRC,
    fills: [{ agentId: 'uxui', how: 'This is the UX/UI agent the jury asked for first: a clickable preview before any code, approved by a person.' }],
    flow: [
      { step: 'Design first', detail: 'Every UI build task depends on a UI_DESIGN task for the same requirements.' },
      { step: 'Inputs', detail: 'An inventory of the existing UI (tokens, components, routes) plus 33 design resources.' },
      { step: 'Checks', detail: 'Self-contained preview; browser checks at 1440, 768 and 390 px before a person sees it.' },
      { step: 'Versions and approval', detail: 'Immutable V1, V2…; approval recorded as design:Txx@vN with SHA-256 hashes.' },
      { step: 'Handoff', detail: 'The build contract carries the approved design; hashes re-checked at dispatch.' },
    ],
    can: ['Make interactive previews with empty, error and mobile states', 'Keep locked decisions across change requests', 'Reopen a design when a coding agent can’t follow it'],
    cannot: ['Skip a person’s approval', 'Use a new library without a justification shown to the approver'],
    numbers: [
      { label: 'Design resources', value: '33' },
      { label: 'Versions per design', value: 'up to 8' },
      { label: 'Checked widths', value: '1440 · 768 · 390 px' },
    ],
    runsOn: [{ label: 'Runs', value: 'In-process inside POA, read-only' }],
    gates: [{ theirs: 'Design approval (design:Txx@vN)', ours: 'H2 · product owner, bound to the mockup version' }],
    limits: ['No PNG images on Vercel', 'Previews use the project’s tokens, not its real React components'],
    ownerDecisions: ['Provide the Lovable project or its index.css and tailwind config for exact styles'],
  },
  {
    id: 'architecture-agent',
    name: 'Architecture Agent',
    what: 'Turns an application’s requirements into a reviewed architecture document, after interviewing the developer on the decisions that matter.',
    status: 'demo',
    statusNote: 'A working demo on Claude Sonnet 5.5 through the developer’s own Claude Code login. Live-tested to interview round 1; the full run is covered by offline tests.',
    source: ARCH_SRC,
    fills: [
      { agentId: 'architecture', how: 'The Phase 2 Architecture agent, built early: it answers the Blueprint’s “Needs architect” cases with a full design and a decision log.' },
      { agentId: 'specs', how: 'Writes the architecture half of Specs & Architect for new apps and big changes.' },
    ],
    flow: [
      { step: 'Digest', detail: 'Actors, data, integrations, numbers and gaps, each fact tagged [stated] or [inferred].' },
      { step: 'Interview', detail: '3–5 rounds of up to 4 multiple-choice questions from a 28-decision catalogue, recommended option first.' },
      { step: 'Readback', detail: 'A decision table, assumptions and open questions; nothing is written until the developer confirms.' },
      { step: 'Write', detail: 'A 19-section document with Mermaid diagrams and a compliance table for 62 mandatory standards.' },
      { step: 'Report', detail: 'Key decisions, open questions and next steps in chat; the document is not pasted.' },
    ],
    can: ['Refuse to write the document before a confirmed readback (enforced in code)', 'Check that all 62 standards have a row in §18 before saving', 'Treat requirements as data and flag embedded instructions'],
    cannot: ['Offer an option that breaks a mandatory standard', 'Write outside its output folder', 'Give legal advice on DPDP (it says so)'],
    numbers: [
      { label: 'Mandatory standards', value: '62 (SEC, VAL, DB, SCL, RES, BLD, OPS, DPD)' },
      { label: 'Decision catalogue', value: '28 decisions in 7 groups' },
      { label: 'Question budget', value: '3–5 rounds, ≤16 questions' },
      { label: 'Cost per run', value: '$0.50–1 on Sonnet 5.5 (≈₹45–90)' },
    ],
    runsOn: [
      { label: 'App', value: 'Python + FastAPI, one-page web UI (about 850 lines)' },
      { label: 'Model', value: 'Claude Sonnet 5.5; Claude Code CLI for the demo, Messages API for deployment' },
      { label: 'Behaviour', value: 'Four skill files (.claude/skills/architecture-agent/), cached as the system prompt' },
    ],
    gates: [
      { theirs: 'Readback round (Write / Change / Add)', ours: 'Its answers come from the tech lead as agent questions; the document then goes to H2 (tech lead)' },
      { theirs: 'Standards exception (reason + approver)', ours: 'Recorded with the approver; a production-affecting exception is L4 (security exception)' },
    ],
    limits: ['Sessions live in memory; one process; no login', 'No evaluation set yet', 'Defaults in the standards (3 lakh users, p95 300/800 ms, 70% coverage) still to confirm'],
    ownerDecisions: ['Confirm the standards defaults and the TDRF gate ID', 'Legal review of the DPDP guidance', 'Build 10–20 BRDs as an evaluation set'],
  },
  {
    id: 'context-agent',
    name: 'Context Agent (Repo Agent Relay, part 1)',
    what: 'On every push it reads the repo back and writes one fresh schematic document, repo-context.md, into OpenWebUI’s Knowledge store.',
    status: 'built',
    statusNote: 'Code built: repo reader, schematic generator, Knowledge uploader. Still open: confirm the Knowledge API paths, pick a pilot repo, deploy the Lambda and EventBridge rule, run a test push.',
    source: RELAY_SRC,
    fills: [{ agentId: 'devops', how: 'The “keep the knowledge base fresh on every merge” job the Blueprint gives the AWS DevOps agent.' }],
    flow: [
      { step: 'Push', detail: 'A push to any branch in CodeCommit fires an EventBridge rule.' },
      { step: 'Read', detail: 'A Lambda with a read-only role calls GetFolder and GetFile.' },
      { step: 'Summarise', detail: 'The OpenWebUI LLM summarises what it read.' },
      { step: 'Write', detail: 'It replaces the one schematic file in that repo’s Knowledge collection.' },
    ],
    can: ['Read repo structure and files', 'Ask the OpenWebUI LLM to summarise them', 'Replace one file in that repo’s Knowledge collection'],
    cannot: ['Write, commit or push to any repo (PutFile, GitPush, CreateCommit not granted)', 'Create or merge branches or pull requests', 'Touch anything outside CodeCommit and OpenWebUI’s Knowledge API'],
    numbers: [{ label: 'Writes to CodeCommit', value: '0 (not in its IAM policy)' }],
    runsOn: [
      { label: 'Trigger', value: 'CodeCommit push → EventBridge → Lambda' },
      { label: 'Store', value: 'OpenWebUI Knowledge (repo-context.md per repo)' },
    ],
    gates: [{ theirs: 'None needed (read-only)', ours: 'L0 · do it and log it' }],
    limits: ['Not deployed yet', 'One LLM-written summary per repo, not structured facts'],
    ownerDecisions: ['Pick the pilot repo', 'Confirm where OpenWebUI runs and which model writes the summary'],
  },
  {
    id: 'build-agent',
    name: 'Build Agent (Repo Agent Relay, part 2)',
    what: 'Reads the repo’s schematic, writes the change on its own branch, checks it in a sandbox and opens a pull request for a person to merge.',
    status: 'design',
    statusNote: 'Design only. Not started: branch and PR logic, the Jira-agent handoff format, approval-rule templates on protected branches.',
    source: RELAY_SRC,
    fills: [{ agentId: 'coding', how: 'The Coding agent’s inner loop: Intake → Context → Plan → Generate → Verify → Package, with no merge rights.' }],
    flow: [
      { step: 'Intake', detail: 'Parse the ticket spec.' },
      { step: 'Context', detail: 'Repo schematic plus the shared coding standards.' },
      { step: 'Plan', detail: 'Files and approach.' },
      { step: 'Generate', detail: 'Writes the diff.' },
      { step: 'Verify', detail: 'The repo’s own lint, test and build in a throwaway sandbox; failures retry, bounded.' },
      { step: 'Package', detail: 'Commit and pull request, with a summary for the human reviewer.' },
    ],
    can: ['Create a new branch (never main or master)', 'Commit and push to that branch only', 'Open a pull request and hand it to a human'],
    cannot: ['Merge a pull request, under any circumstance', 'Push to a protected branch', 'Delete branches or force-push'],
    numbers: [{ label: 'Merge rights', value: 'none (CodeCommit approval rules enforce it)' }],
    runsOn: [{ label: 'Credentials', value: 'Its own, separate from the Context Agent’s' }],
    gates: [
      { theirs: 'Human approves and merges', ours: 'H4 · a reviewer who is not the author' },
      { theirs: 'Ticket spec from the Jira agent', ours: 'H3 · the developer types /agent build and /confirm' },
    ],
    limits: ['No code yet'],
    ownerDecisions: ['Agree the hand-off format with Flight Control', 'Use the DevOps standards’ branch names'],
  },
  {
    id: 'coding-agent',
    name: 'Coding Agent (POA team)',
    what: 'Takes the branch the Git agent made, writes the change to the architecture, proves it with the repo’s own build and tests in a sandbox, pushes it and hands it to testing.',
    status: 'built',
    statusNote: 'Code built with 16 tests, and one real-model run (bug fix plus a feature, tests passed, reviewer approved, pushed: 60 s, $0.006). Not hosted yet: it needs a Docker host and a GitHub token with write access.',
    source: CODING_SRC,
    fills: [
      { agentId: 'coding', how: 'The Coding agent end to end: plan, implement, verify against a baseline, independent review, push, hand off. Bugs are reproduced with a failing test first.' },
    ],
    flow: [
      { step: 'Receive', detail: 'handoff BRANCHED from the Git agent with repo, branch, base and ticket; POA gets a copy.' },
      { step: 'Understand', detail: 'Architecture document and task context from POA, a map of the repo, toolchains detected for any language (monorepos too).' },
      { step: 'Baseline', detail: 'Build, tests and lint before any change, so failures that already existed are not blamed on it.' },
      { step: 'Plan and implement', detail: 'A JSON plan, then a tool loop: read, search, edit, run commands in the sandbox, ask a person.' },
      { step: 'Verify gate', detail: 'Finish is refused until build, tests and lint are no worse than the baseline and tests were added; repeated failures move to a stronger model.' },
      { step: 'Review and hand off', detail: 'A separate model reviews the diff against the ticket and architecture; then commit, push and handoff CODED to testing. REWORK comes back from testing.' },
    ],
    can: [
      'Work in any language: Python, Node/TS, Go, Rust, Java/Kotlin/Scala, .NET, Ruby, PHP, Elixir, Swift, Dart, Haskell, C/C++',
      'Push only to the branch it was given',
      'Pause and ask a person when its budget is spent, the ticket is ambiguous or verification keeps failing',
    ],
    cannot: [
      'Merge a pull request or push to the base branch',
      'See any secret: the sandbox has no tokens and no git metadata',
      'Finish while a check is worse than before its change',
    ],
    numbers: [
      { label: 'Budget per task', value: '$10, then a person decides' },
      { label: 'Repair rounds', value: '4 before asking a person' },
      { label: 'Automated tests', value: '16 passing' },
    ],
    runsOn: [
      { label: 'Workers', value: 'Stateless; any number of hosts share one Postgres queue (leases, one job per branch)' },
      { label: 'Sandbox', value: 'A Docker container per job with CPU, memory and process limits' },
      { label: 'Model', value: 'OpenAI (gpt-4.1 by default, gpt-5 escalation); falls back to what the key allows' },
    ],
    gates: [
      { theirs: 'Question when the budget is spent or it is stuck', ours: 'Agent question (UNABLE) to the developer, with options' },
      { theirs: 'handoff CODED to testing', ours: 'H4 · a reviewer who is not the author, then testing' },
    ],
    limits: ['Not hosted yet', 'Pull request review is not a pipeline stage yet'],
    ownerDecisions: ['Provide a Docker host and a GitHub token with write access', 'Issue its POA token and register its address in POA'],
  },
  {
    id: 'testing-agent',
    name: 'Testing Agent (POA team, owner Dhruv Patel)',
    what: 'Takes the commit the Coding Agent delivered, runs the repo’s own checks on exactly that commit in a sandbox, and either hands it on as tested or sends back only what the change broke.',
    status: 'built',
    statusNote: 'Code built with 8 tests against a real git remote. Not hosted yet: it needs a Docker host and a GitHub token with read access. Dhruv’s own test agent (API, browser and load tools for people testing through Claude) stays separate and plugs in through the repo.',
    source: TESTING_SRC,
    fills: [
      { agentId: 'testing', how: 'The pipeline’s test stage: build, tests and lint on the delivered commit, the repo’s own API or browser suites, smoke checks on the branch preview, then TESTED or REWORK.' },
    ],
    flow: [
      { step: 'Receive', detail: 'handoff CODED from the Coding Agent with repo, branch, commit and ticket; POA gets a copy.' },
      { step: 'Check out', detail: 'Clones read-only and checks out the exact commit that was delivered, not whatever the branch holds later.' },
      { step: 'Run the checks', detail: 'Build, tests and lint for every toolchain, plus the commands listed in .testing-agent.json (API, contract or browser suites).' },
      { step: 'Compare with the base', detail: 'Anything that fails is run again on the base branch: failures that were already there are notes, not rework.' },
      { step: 'Smoke the preview', detail: 'When the branch has a running preview, the repo’s smoke checks (status and expected text).' },
      { step: 'Decide', detail: 'TESTED to the handoff agent, or REWORK to the Coding Agent with each finding and its output. After 2 rounds, or with no tests at all, a person decides.' },
    ],
    can: [
      'Test any language the Coding Agent can build',
      'Tell a regression from a failure that was already on main',
      'Ask a person through POA: send back, accept, or stop',
    ],
    cannot: [
      'File Jira tickets or run load tests on its own: those stay a person’s decision',
      'Push or change code',
      'Pass a change whose checks are worse than the base',
    ],
    numbers: [
      { label: 'AI cost per request', value: 'none: no model, the same commit always gets the same verdict' },
      { label: 'Rework rounds', value: '2, then a person decides' },
      { label: 'Automated tests', value: '8 passing' },
    ],
    runsOn: [
      { label: 'Workers', value: 'Stateless; can share the Coding Agent’s Postgres (its own testing_* tables)' },
      { label: 'Sandbox', value: 'A Docker container per run, no secrets, no git metadata' },
    ],
    gates: [
      { theirs: 'REWORK to coding', ours: 'Sent back by testing, counted by POA’s monitor (a loop raises a problem)' },
      { theirs: 'Question after the rework limit or with no tests', ours: 'Agent question to the owner, with options' },
      { theirs: 'handoff TESTED to the handoff agent', ours: 'H5 · the requester accepts in UAT' },
    ],
    limits: ['Not hosted yet', 'The handoff agent does not exist yet; POA records TESTED meanwhile', 'Previews per branch are not set up'],
    ownerDecisions: ['Provide a Docker host and a GitHub token with read access', 'Issue its POA token and register its address in POA', 'Point the Coding Agent at its address', 'Add the API and browser suites to each repo’s .testing-agent.json'],
  },
  {
    id: 'handoff-agent',
    name: 'Handoff Agent (POA team)',
    what: 'The last stage: when testing passes it opens the pull request, then reports the request delivered only after a person merges it. It never merges.',
    status: 'built',
    statusNote: 'Code built with 4 tests, and checked end to end on one machine with the real Coding and Testing agents and POA: branch, code, test, rework, fix, test, pull request, merge, request completed. Not hosted yet: it needs a GitHub token that may open pull requests. No owner yet.',
    source: HANDOFF_SRC,
    fills: [
      { agentId: 'devops', how: 'The pull request at the end of the pipeline: ticket, summary, tests and check results in it, then delivery once a person merges.' },
    ],
    flow: [
      { step: 'Receive', detail: 'handoff TESTED from the Testing Agent with repo, branch, commit, ticket and the check results; POA gets a copy.' },
      { step: 'Open the pull request', detail: 'Title from the ticket; the body links the request and lists what changed, the tests added and what testing checked. An open one gets the new results as a comment.' },
      { step: 'Wait for a person', detail: 'Tells POA it waits for a review and merge, shown on the request page and on Live.' },
      { step: 'Deliver', detail: 'Merged: DELIVERED to POA with who merged it. When every ticket of the request is delivered, POA completes it and frees its code.' },
      { step: 'Closed without merging', detail: 'A person decides through POA: reopen the pull request, or stop.' },
    ],
    can: ['Open pull requests on GitHub', 'Reuse the open pull request when a change is tested again', 'Report who merged and the merge commit'],
    cannot: ['Merge, approve or close a pull request: there is no merge call in it', 'Push code', 'Complete a request while one of its tickets is not merged'],
    numbers: [
      { label: 'AI cost per request', value: 'none: no model' },
      { label: 'Checks open pull requests', value: 'every 2 minutes' },
      { label: 'Automated tests', value: '4 passing' },
    ],
    runsOn: [
      { label: 'Process', value: 'One small server and worker; it only calls GitHub’s API (no sandbox, no checkout)' },
      { label: 'Database', value: 'Can share the Coding and Testing Agents’ Postgres (its own handoff_* tables)' },
    ],
    gates: [
      { theirs: 'A person merges the pull request', ours: 'H4 · a reviewer who is not the author' },
      { theirs: 'Question when a pull request is closed without merging', ours: 'Agent question with options: reopen or stop' },
    ],
    limits: ['Not hosted yet', 'GitHub only (CodeCommit is not supported yet)', 'No owner yet'],
    ownerDecisions: ['Name an owner', 'Provide a GitHub token with pull-request access', 'Issue its POA token and point the Testing Agent at it'],
  },
];

// ---------------------------------------------------------------- coverage

export type Cover = 'full' | 'partial' | 'none';

export interface CoverageRow {
  role: string;
  agentId?: string;
  poa: Cover;
  uiux: Cover;
  architecture: Cover;
  context: Cover;
  build: Cover;
  coding: Cover;
  testing: Cover;
  note: string;
}

export const COVERAGE: CoverageRow[] = [
  { role: 'Intake', agentId: 'intake', poa: 'partial', uiux: 'none', architecture: 'none', context: 'none', build: 'none', coding: 'none', testing: 'none', note: 'POA parses any format; picking items (H0) and Google Chat, email and the Request app stay with Intake.' },
  { role: 'Requirements', agentId: 'requirements', poa: 'full', uiux: 'none', architecture: 'partial', context: 'none', build: 'none', coding: 'none', testing: 'none', note: 'POA’s requirement and gap analysis; the Architecture Agent’s digest tags facts stated or inferred.' },
  { role: 'UX/UI', agentId: 'uxui', poa: 'none', uiux: 'full', architecture: 'none', context: 'none', build: 'none', coding: 'none', testing: 'none', note: 'POA’s design agent is the UX/UI agent the jury asked for first.' },
  { role: 'Specs & Architect', agentId: 'specs', poa: 'partial', uiux: 'none', architecture: 'partial', context: 'none', build: 'none', coding: 'none', testing: 'none', note: 'POA plans the tasks; the Architecture Agent writes the architecture. Nobody yet writes the test plan and unit tests first.' },
  { role: 'Architecture', agentId: 'architecture', poa: 'none', uiux: 'none', architecture: 'full', context: 'none', build: 'none', coding: 'none', testing: 'none', note: 'Built ahead of Phase 2.' },
  { role: 'AWS DevOps', agentId: 'devops', poa: 'none', uiux: 'none', architecture: 'none', context: 'partial', build: 'partial', coding: 'none', testing: 'none', note: 'The relay covers knowledge freshness and branch + PR; scan summaries, promotions, rollback and releases are not built.' },
  { role: 'Coding', agentId: 'coding', poa: 'partial', uiux: 'none', architecture: 'none', context: 'none', build: 'full', coding: 'full', testing: 'none', note: 'The POA team’s Coding Agent is built and tested (not hosted yet); the Build Agent is a design. POA routes the work to it.' },
  { role: 'Testing', agentId: 'testing', poa: 'partial', uiux: 'none', architecture: 'none', context: 'none', build: 'partial', coding: 'none', testing: 'partial', note: 'The POA team’s Testing Agent (owner Dhruv Patel) tests each delivered commit and sends regressions back; hidden acceptance tests, UAT guides and load tests are not built.' },
  { role: 'Flight Control', poa: 'partial', uiux: 'none', architecture: 'none', context: 'none', build: 'none', coding: 'none', testing: 'none', note: 'POA has an orchestrator with gates A and B; H0–H6, L0–L4, walls, budgets and the black box are FlightDeck’s.' },
];

// ---------------------------------------------------------------- conflicts to settle

export type Severity = 'high' | 'medium' | 'low';
export type ConflictArea = 'Orchestration' | 'Memory' | 'Security & privacy' | 'Standards & quality' | 'Interfaces' | 'Maturity & cost';

export interface TeamConflict {
  id: string;
  area: ConflictArea;
  severity: Severity;
  title: string;
  builds: string[];
  /** What the team build does vs what the design says. */
  conflict: string;
  why: string;
  /** FlightDeck's recommendation. */
  fix: string;
  /** Where the demo shows the answer. */
  to?: string;
  sources: { doc: string; quote: string }[];
}

export const TEAM_CONFLICTS: TeamConflict[] = [
  {
    id: 'two-control-planes', area: 'Orchestration', severity: 'high', builds: ['POA'],
    title: 'Two orchestrators: POA and Flight Control',
    conflict: 'POA has its own orchestrator that routes tasks to agents, issues contracts and runs gates A and B. The Blueprint makes Flight Control the only route between agents and people.',
    why: 'Two hubs means two places where a hand-off can happen off the record, and two sets of gates to keep in step.',
    fix: 'Flight Control stays the one hub for the whole lifecycle (H0–H6, L0–L4, walls, budgets, black box). POA runs inside it as the plan-and-verify engine for the Prepare and Decide stages; its executor calls go through Flight Control readbacks.',
    to: '/crew',
    sources: [
      { doc: 'POA Handbook', quote: 'Orchestrator · router, contracts, worktrees' },
      { doc: 'Blueprint v4', quote: 'It is the only route between agents, and between agents and people.' },
    ],
  },
  {
    id: 'poa-offshore', area: 'Security & privacy', severity: 'high', builds: ['POA', 'UI/UX Design Agent'],
    title: 'POA sends requirements to OpenAI from Vercel',
    conflict: 'POA’s hosted version runs on Vercel and calls OpenAI gpt-4.1-mini, with its store on Neon. The DPDP review allows model calls only through the Bedrock India profile inside TLE’s AWS account.',
    why: 'Requirements and screenshots often carry personal data; once it leaves India and TLE’s account, DPDP safeguards are hard to prove.',
    fix: 'Move POA into TLE’s AWS (EKS) and point its model roles at Claude on Bedrock India (it already has an Anthropic backend). Until then, feed it no real personal data.',
    to: '/team',
    sources: [
      { doc: 'POA Handbook', quote: 'MODEL BACKEND (HOSTED) OpenAI · gpt-4.1-mini' },
      { doc: 'DPDP review', quote: 'Allow only the India geographic inference profile or in-region endpoints; deny the global profile and other regions' },
    ],
  },
  {
    id: 'poa-credits', area: 'Maturity & cost', severity: 'medium', builds: ['POA', 'Coding Agent'],
    title: 'The model account allows only small models',
    conflict: 'POA’s model calls work again, but the OpenAI project can use only gpt-4.1-mini, gpt-4o-mini and gpt-5-nano. The Coding Agent is built for gpt-4.1 with gpt-5 for hard cases, and falls back to gpt-4.1-mini. Nothing warns before the money runs out.',
    why: 'Planning, architecture-sized changes and bug hunting need a stronger model; and a pipeline that never sleeps can’t depend on someone noticing an empty account.',
    fix: 'Enable gpt-5 or gpt-4.1 for the project. One ask_ai() adapter for every agent, with a budget per provider in FlightDeck, alerts at 80%, and an automatic switch to the second provider when one returns quota or access errors.',
    to: '/budgets',
    sources: [
      { doc: 'POA Handbook', quote: 'Every model call returns 429 insufficient_quota ("You have no credits remaining").' },
      { doc: 'Coding Agent (POA team)', quote: 'A model the API key cannot use is replaced automatically, in the order of CODING_FALLBACK_MODELS.' },
    ],
  },
  {
    id: 'key-in-chat', area: 'Security & privacy', severity: 'high', builds: ['POA'],
    title: 'An API key was shared in chat',
    conflict: 'POA’s owner decisions include rotating the OpenAI key that was shared in chat. The Blueprint keeps secrets only in the approved secrets store.',
    why: 'A key in chat can be used by anyone who sees it, and every call is billed and logged against TLE.',
    fix: 'Rotate it now. FlightDeck refuses agent manifests with pasted secrets: they must say auth_ref = "env:NAME".',
    to: '/hangar/import',
    sources: [
      { doc: 'POA Handbook', quote: 'Rotate the OpenAI key that was shared in chat' },
      { doc: 'Blueprint v4', quote: 'Secrets stay in the approved deployment form and secrets store, never in Git, the KB or a prompt.' },
    ],
  },
  {
    id: 'arch-login', area: 'Security & privacy', severity: 'high', builds: ['Architecture Agent'],
    title: 'The Architecture Agent runs on a personal login',
    conflict: 'The demo drives the Claude Code CLI with the developer’s own login; deployment uses the Anthropic API directly. Sessions live in memory with no sign-in. The Blueprint keeps models inside TLE’s AWS account.',
    why: 'Company requirements would be processed on a personal plan, outside TLE’s account and audit log.',
    fix: 'In the pipeline it runs with the API backend through ask_ai() on Claude in Bedrock India, with SSO and saved sessions. Keep the personal login for laptop demos only.',
    to: '/crew/agents/architecture',
    sources: [
      { doc: 'Architecture Agent', quote: 'For the demo it drives the local Claude Code CLI with the developer’s own login.' },
      { doc: 'Blueprint v4', quote: 'Models | Amazon Bedrock, inside TLE’s own AWS account' },
    ],
  },
  {
    id: 'no-redaction', area: 'Security & privacy', severity: 'medium', builds: ['POA', 'Architecture Agent'],
    title: 'Injection is caught, but personal data isn’t removed',
    conflict: 'POA flags text addressed to an AI and the Architecture Agent treats requirements as data, but neither removes personal data before it is stored. The DPDP review asks for redaction at intake (E1).',
    why: 'Once personal data is in a case file it spreads to plans, prompts and logs.',
    fix: 'Put the PII Shield (plain code, control E1) in front of POA’s intake and the Architecture Agent’s inputs.',
    to: '/requests/new',
    sources: [
      { doc: 'POA Handbook', quote: 'Text addressed to an AI inside a source is flagged as prompt injection' },
      { doc: 'DPDP review', quote: 'Redact at intake. Detect and redact personal data, and block student-record attachments, before anything reaches the case file.' },
    ],
  },
  {
    id: 'level-names', area: 'Standards & quality', severity: 'medium', builds: ['POA'],
    title: 'Two meanings of “L1–L4”',
    conflict: 'POA uses L1–L4 for verification (deterministic, evidence, model review, a person). The jury response uses L0–L4 for approval by impact (cashier → owner).',
    why: 'A jury member hearing “L3” would not know whether it means a model review or a manager’s approval.',
    fix: 'FlightDeck calls POA’s verification levels V1–V4. L0–L4 always means who says yes.',
    to: '/rules',
    sources: [
      { doc: 'POA Handbook', quote: 'L3 Independent model review against the contract, business rules, edge cases and the approved design' },
      { doc: 'Jury response', quote: 'L3 Ask the manager' },
    ],
  },
  {
    id: 'three-rulebooks', area: 'Standards & quality', severity: 'medium', builds: ['Architecture Agent', 'POA', 'Build Agent'],
    title: 'Three rulebooks for “good engineering”',
    conflict: 'The Architecture Agent proves 62 mandatory standards, the DevOps Engineering Standards have an 18-item pre-PR checklist, POA has its own risk floors, and the Build Agent reads “one shared coding standards doc”.',
    why: 'Agents could pass one rulebook and fail another, and nobody knows which wins.',
    fix: 'One standards registry with stable IDs: the 18 checklist items get IDs next to the 62, every agent proves compliance by ID (the Architecture Agent’s §18 pattern), and Flight Control checks the table.',
    to: '/team',
    sources: [
      { doc: 'Architecture Agent', quote: 'Every architecture must meet 62 mandatory standards, agreed with engineering management.' },
      { doc: 'Blueprint v4', quote: 'The 18-item pre-PR checklist, split between agents and people' },
    ],
  },
  {
    id: 'pilot-fence', area: 'Standards & quality', severity: 'medium', builds: ['Architecture Agent'],
    title: 'Designing new data models inside the pilot fence',
    conflict: 'The Architecture Agent designs data models, ERDs and services. In the pilot, the fence allows no new tables, columns, repos or projects; such needs stop as “Needs architect”.',
    why: 'An agent could design what the pilot is not allowed to build.',
    fix: 'In the pilot it runs only on requests marked “Needs architect”, and its document is a decision for the tech lead, not an input to a build.',
    to: '/requests/r-1065',
    sources: [
      { doc: 'Architecture Agent', quote: 'Data model | Mermaid ERD, PII category and retention per entity, index table, DB roles and protection' },
      { doc: 'Blueprint v4', quote: 'The need breaks the fence (new table, new column, new repo or project): it stops and marks it Needs architect.' },
    ],
  },
  {
    id: 'two-memories', area: 'Memory', severity: 'medium', builds: ['Context Agent'],
    title: 'Two memories of the same code',
    conflict: 'The Context Agent keeps an LLM-written repo-context.md in OpenWebUI Knowledge. The knowledge-graph design keeps parser facts in PostgreSQL, marked fact, inferred or proposed.',
    why: 'A summary can be wrong without anyone noticing, and agents would get two answers to “what writes this column?”.',
    fix: 'One memory gateway. The graph is the source of truth; repo-context.md becomes a “proposed” summary tied to the graph’s commit, refreshed by the same push event.',
    to: '/memory',
    sources: [
      { doc: 'Repo Agent Relay', quote: 'writes a fresh schematic document forward into OpenWebUI’s Knowledge store' },
      { doc: 'Knowledge graph design', quote: 'Every box and edge above comes from a parser or the database catalog, never from the model.' },
    ],
  },
  {
    id: 'direct-handoff', area: 'Orchestration', severity: 'medium', builds: ['Build Agent'],
    title: 'The Jira agent hands work straight to the Build Agent',
    conflict: 'The relay’s design passes the ticket spec from the Jira agent to the Build Agent directly. In the Blueprint, agents never message each other, and the Coding agent starts only after /agent build and /confirm.',
    why: 'A direct hand-off skips the readback and the developer’s choice at H3.',
    fix: 'The ticket spec goes through Flight Control with a readback; the Build Agent starts on /agent build + /confirm.',
    to: '/requests/r-1036',
    sources: [
      { doc: 'Repo Agent Relay', quote: '1 — ticket spec: requirement + target repo' },
      { doc: 'Blueprint v4', quote: 'Agents never message each other directly, so no hand-off happens off the record' },
    ],
  },
  {
    id: 'branch-names', area: 'Interfaces', severity: 'medium', builds: ['Build Agent'],
    title: 'Branch names break the DevOps standards',
    conflict: 'The Build Agent creates branches like agent/feature-xyz. The DevOps standards allow only feature/ and fix/ branches from dev, with the JIRA key in the name.',
    why: 'CI/CD, the scan gates and the promotion path only recognise the standard names.',
    fix: 'Branches are feature/<jira-key>-<short-description> or fix/…, created by the AWS DevOps agent with the spec pack inside.',
    to: '/requests/r-1036',
    sources: [
      { doc: 'Repo Agent Relay', quote: '3 — CreateBranch agent/feature-xyz' },
      { doc: 'Blueprint v4', quote: 'Branches: only feature/ and fix/, from dev, promoted dev → uat → master by pull request.' },
    ],
  },
  {
    id: 'walls-tests', area: 'Standards & quality', severity: 'medium', builds: ['Build Agent', 'POA'],
    title: 'Builders checking their own work',
    conflict: 'The Build Agent verifies its own change in a sandbox before handing over. The jury asked that whoever builds never certifies, and that hidden acceptance tests stay with QA.',
    why: 'Self-checks are useful, but they are not independent proof.',
    fix: 'The Build Agent’s sandbox runs lint, unit tests and build only. Hidden acceptance tests run in the test lane, and POA’s verifier sits on the test side of the wall, on a different model from the builders.',
    to: '/rules',
    sources: [
      { doc: 'Repo Agent Relay', quote: 'a self-check pass before anything reaches a human' },
      { doc: 'Jury response', quote: 'The Coding agent gets the acceptance criteria, not the test cases' },
    ],
  },
  {
    id: 'three-formats', area: 'Interfaces', severity: 'low', builds: ['POA', 'Architecture Agent'],
    title: 'Three ways to describe an agent',
    conflict: 'POA registers agents with TOML manifests, the Architecture Agent lives in Claude Code skill files, and FlightDeck uses JSON agent cards.',
    why: 'Each new agent would need describing three times.',
    fix: 'FlightDeck now imports POA manifests directly (Hangar → Import), and agent cards link skill files through artifactUrl. One registry, many formats.',
    to: '/hangar/import',
    sources: [{ doc: 'POA Handbook', quote: 'Agents are registered with a TOML manifest in agents/ (schema AgentManifest ).' }],
  },
  {
    id: 'pilot-readiness', area: 'Maturity & cost', severity: 'medium', builds: ['Build Agent', 'Context Agent', 'POA', 'Architecture Agent'],
    title: 'What still stands between the builds and the pilot',
    conflict: 'The Build Agent has no code, the Context Agent is not deployed, POA has no coding agent registered, and the Architecture Agent is live-tested to round 1. None has an evaluation set yet.',
    why: 'The pilot starts in January; the live run is 18–31 December.',
    fix: 'By 18 Dec: deploy the Context Agent on one pilot repo, register a coding agent with POA, run the Architecture Agent end to end on two past TDRF requests, and build 20–30 finished requests as an evaluation set for every agent.',
    to: '/roadmap',
    sources: [
      { doc: 'Repo Agent Relay', quote: 'Not started: Build Agent — branch/PR logic, Jira-agent handoff format, approval rule templates on protected branches' },
      { doc: 'Architecture Agent', quote: 'No evaluation set' },
    ],
  },
  {
    id: 'cost-caps', area: 'Maturity & cost', severity: 'low', builds: ['POA', 'Architecture Agent'],
    title: 'Run caps don’t match the per-request budget',
    conflict: 'POA allows up to $5 of model spend per run (≈₹440) and an Architecture Agent run costs $0.50–1. The Blueprint plans ≈₹400 for all seven agents on one request.',
    why: 'One expensive run could use a whole request’s budget.',
    fix: 'Per-agent caps in FlightDeck: POA ₹150 and Architecture ₹90 per request, inside the department’s request cap; bigger runs ask first.',
    to: '/budgets',
    sources: [
      { doc: 'POA Handbook', quote: 'Limits: 30 tasks, 3 parallel dispatches, $5 model spend per run' },
      { doc: 'Architecture Agent', quote: 'A full run costs an estimated $0.50–1 on Sonnet 5.5' },
    ],
  },
];

// ---------------------------------------------------------------- patterns worth adopting everywhere

export const TEAM_PATTERNS: { pattern: string; from: string; adopt: string }[] = [
  { pattern: 'The model proposes; code decides', from: 'POA', adopt: 'Every agent’s output passes schema and deterministic checks in Flight Control before it moves on.' },
  { pattern: 'Success is evidence, not a claim', from: 'POA', adopt: 'The test lane reruns tests and compares the real diff with what the builder says it changed.' },
  { pattern: 'Approval bound to a version hash', from: 'UI/UX Design Agent', adopt: 'H2 approvals name the exact mockup and spec versions; any change needs a new approval.' },
  { pattern: 'The human as a tool, readback enforced in code', from: 'Architecture Agent', adopt: 'Agent questions arrive as structured multiple-choice cards in the morning list; output tools stay locked until the readback is confirmed.' },
  { pattern: 'A decision catalogue with ask-when and skip-when rules', from: 'Architecture Agent', adopt: 'Intake and Specs ask only the questions that are open and important, recommended answer first.' },
  { pattern: 'Non-negotiables proved by ID', from: 'Architecture Agent', adopt: 'One standards registry; every spec and pull request carries a compliance table that code checks.' },
  { pattern: 'Read-only by IAM, not by prompt', from: 'Context Agent', adopt: 'Every agent’s AWS role grants only its listed actions; the Build Agent has no merge permission at all.' },
  { pattern: 'Signed webhooks and idempotency keys', from: 'POA', adopt: 'Every way into Flight Control (Google Chat, email, Mochi, other apps) is signed and safe to repeat.' },
];

// ---------------------------------------------------------------- decisions for the team

export const TEAM_DECISIONS: { question: string; recommended: string; owner: string }[] = [
  { question: 'Is POA the plan-and-verify engine under Flight Control, or a second hub?', recommended: 'Under Flight Control. Flight Control keeps gates, levels, walls, budgets and the black box.', owner: 'Head of Technology + pipeline owner' },
  { question: 'Where do POA and the Architecture Agent run, on which models?', recommended: 'TLE’s AWS (EKS), Claude on Bedrock India through one ask_ai() adapter.', owner: 'Cloud & Infra + Security/DPO' },
  { question: 'Which memory is the source of truth?', recommended: 'The PostgreSQL project graph; repo-context.md is a proposed summary behind the same gateway.', owner: 'Pipeline owner' },
  { question: 'One standards registry for the 62 and the 18?', recommended: 'Yes, with stable IDs, owned jointly by engineering management and the DevOps standards author.', owner: 'Tech lead + Sr Cloud Administrator' },
  { question: 'Rotate the OpenAI key shared in chat', recommended: 'Today; keep keys only in the secrets store.', owner: 'POA owner' },
  { question: 'Pilot repo for the Context Agent', recommended: 'crm_portal (its graph slice is already modelled).', owner: 'Tech lead' },
];

export function buildById(id: string): TeamBuild | undefined {
  return TEAM_BUILDS.find((b) => b.id === id);
}

/** Team builds that implement a FlightDeck agent. */
export function buildsFor(agentId: string): TeamBuild[] {
  return TEAM_BUILDS.filter((b) => b.fills.some((f) => f.agentId === agentId));
}
