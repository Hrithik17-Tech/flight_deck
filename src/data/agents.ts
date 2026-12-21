import type { Agent, AgentStats, Lane, ModelChoice } from '../domain/types';

/** Day-theme lane colours (validated categorical order). Screens should prefer var(--<lane>) so Night gets its own steps. */
export const LANE_COLORS: Record<Lane, string> = {
  business: '#257DE0',
  build: '#F47230',
  test: '#00B894',
  uat: '#F2A600',
  platform: '#6A4CE2',
};

const SONNET: ModelChoice = { provider: 'bedrock-india', model: 'Claude Sonnet 5.5', tier: 'balanced' };
const HAIKU: ModelChoice = { provider: 'bedrock-india', model: 'Claude Haiku 5.5', tier: 'fast' };
const OPUS: ModelChoice = { provider: 'bedrock-india', model: 'Claude Opus 5.5', tier: 'deep' };
const CHECKER: ModelChoice = { provider: 'bedrock-india', model: 'Claude Opus 5.5', tier: 'deep', note: 'Checker: a different model and strict settings from the builders, so they don’t share blind spots.' };
const ENGINE: ModelChoice = { provider: 'bedrock-india', model: 'Claude Sonnet 5.5 via coding engine', tier: 'balanced', note: 'Runs Aider or Claude Code unattended in a short-lived workspace; engine picked in Build.' };

function stats(jobsDone: number, readbackMatch: number, firstPass: number, avgMinutes: number, costMonth: number): AgentStats {
  return { jobsDone, readbackMatch, firstPass, avgMinutes, costToday: 0, costMonth, tokensMonth: Math.round((costMonth / 175) * 1_000_000), active: 0 };
}

type AgentSeed = Omit<Agent, 'status' | 'createdAt' | 'source' | 'trust' | 'version' | 'awsRole' | 'dept'> &
  Partial<Pick<Agent, 'dept' | 'version'>>;

function mk(a: AgentSeed, trust: number): Agent {
  return {
    ...a,
    dept: a.dept ?? 'tech',
    version: a.version ?? 'v1.0',
    status: 'live',
    trust,
    awsRole: `agent-${a.id}-role`,
    source: 'seed',
    createdAt: 0,
  };
}

export const SEED_AGENTS: Agent[] = [
  // ------------------------------------------------------------ Phase 1: the Blueprint six + UX/UI
  mk({
    id: 'intake', name: 'Intake', pitchName: 'Requirement Finder', lane: 'business', phase: 1, icon: 'inbox', color: LANE_COLORS.business, model: HAIKU,
    mission: 'Turns any message into clear, separate, checked requests, bugs or answers.',
    starts: ['A message by email, Google Chat, the Request app or Mochi, 24×7', 'New meeting notes'],
    reads: ['The message and attachments, after the PII Shield', 'Feature catalogue', 'Open TDRF items and JIRA bugs'],
    writes: ['Candidate list with a tag and evidence each', 'JIRA bugs', 'Answers to questions', 'Questions to the requester', 'Case file'],
    handsTo: ['Requester (H0)', 'Requirements agent', 'Testing agent (bugs)'],
    never: ['Files a change the requester has not confirmed', 'Keeps personal data that the PII Shield removed'],
    subagentIds: ['pii-shield', 'dup-finder', 'kg-navigator', 'plain-writer', 'notifier', 'cost-meter'],
    contextPack: ['Feature catalogue', 'Glossary', 'Open TDRF items and JIRA bugs', 'Project registry'],
    commandIds: ['read_code', 'draft_doc', 'file_jira_bug'],
    budget: { dailyCeiling: 1000, perJobCap: 40 },
    stats: stats(412, 0.97, 0.93, 9, 3150), ownerId: 'Nikhil', version: 'v1.4',
  }, 92),
  mk({
    id: 'requirements', name: 'Requirements', pitchName: 'Spec Writer (TDRF agent)', lane: 'business', phase: 1, icon: 'file-search', color: LANE_COLORS.business, model: SONNET,
    mission: 'Builds a request people can decide on in one read: problem, research, owner, size and every impacted project.',
    starts: ['The requester submits picked items', 'Someone files straight into TDRF'],
    reads: ['Project registry', 'Project-level code map', 'Similar past requests', 'Owners list', 'Document library'],
    writes: ['TDRF item in TBD, or Agent notes below a person’s words', 'Research and documents', 'Rough mock-up when a screen changes', 'Impacted projects with the reason'],
    handsTo: ['Stakeholders and product owner (H1)', 'Specs & Architect agent once Open'],
    never: ['Moves an item to Open or Closed', 'Rewrites what a person wrote'],
    subagentIds: ['pii-shield', 'dup-finder', 'kg-navigator', 'brd-check', 'plain-writer', 'notifier', 'cost-meter'],
    contextPack: ['Project registry', 'Project-level code map', 'Similar past requests', 'Owners list', 'Document library'],
    commandIds: ['read_code', 'draft_doc'],
    budget: { dailyCeiling: 1000, perJobCap: 90 },
    stats: stats(188, 0.94, 0.88, 41, 4920), ownerId: 'Swen', version: 'v1.2',
  }, 86),
  mk({
    id: 'uxui', name: 'UX/UI', lane: 'business', phase: 1, icon: 'palette', color: LANE_COLORS.business, model: SONNET,
    mission: 'Turns an approved BRD into a clickable mockup by the next morning, so the business sees the thing on day one.',
    starts: ['A BRD passes the readiness check (8 of 10)', 'Comments on a mockup'],
    reads: ['BRD (exact version)', 'Screens and components of the existing app', 'Design rules'],
    writes: ['Clickable HTML mockup with empty, error and mobile states', 'Revision notes'],
    handsTo: ['Product owner and requester (H2)', 'Testing agent (compares built screens with the mockup)'],
    never: ['Starts before the BRD passes the readiness check', 'Invents data fields the catalog doesn’t have'],
    subagentIds: ['pii-shield', 'mockup-maker', 'brd-check', 'kg-navigator', 'plain-writer', 'cost-meter'],
    contextPack: ['Approved BRD', 'Existing screens and components', 'Feature catalogue'],
    commandIds: ['read_code', 'draft_doc'],
    budget: { dailyCeiling: 1000, perJobCap: 120 },
    stats: stats(54, 0.9, 0.79, 62, 3380), ownerId: 'Hrithik', version: 'v0.9',
  }, 74),
  mk({
    id: 'specs', name: 'Specs & Architect', pitchName: 'Tech Spec Writer', lane: 'build', phase: 1, icon: 'drafting-compass', color: LANE_COLORS.build, model: OPUS,
    mission: 'Writes everything a developer and a tester need before any code: BRD, tech spec per component, tests to write first and the test plan.',
    starts: ['A TDRF item is Open', 'A story is filed straight in JIRA'],
    reads: ['TDRF item (exact version)', 'File-level code map', 'DevOps standards', 'Rules and fence', 'Past specs and decisions'],
    writes: ['BRD/PRD', 'Tech spec for ui/ and api/', 'Unit tests to write first', 'Acceptance criteria (Given/When/Then)', 'JIRA stories after approval'],
    handsTo: ['Product owner and tech lead (H2)', 'AWS DevOps agent'],
    never: ['Designs past the fence: no new tables, columns, repos or projects'],
    subagentIds: ['pii-shield', 'kg-navigator', 'code-mapper', 'sql-reader', 'brd-check', 'cost-meter'],
    contextPack: ['File-level code map of impacted projects', 'APIs', 'DevOps standards', 'Rules & fence', 'Past specs and decisions', 'Table cards'],
    commandIds: ['read_code', 'draft_doc', 'push_jira'],
    budget: { dailyCeiling: 1000, perJobCap: 150 },
    stats: stats(141, 0.91, 0.84, 96, 6210), ownerId: 'Yash', version: 'v1.1',
  }, 81),
  mk({
    id: 'devops', name: 'AWS DevOps', lane: 'build', phase: 1, icon: 'server-cog', color: LANE_COLORS.build, model: SONNET,
    mission: 'Owns branches, spec packs, scan summaries, releases and the watch, and keeps the project graph fresh.',
    starts: ['A new JIRA story or hand-made branch', 'Every merge, scan report and deploy', 'Every production alarm', 'Nightly'],
    reads: ['JIRA story', 'Spec pack', 'Repo settings', 'Scan reports', 'CI/CD status', 'ECR tags', 'CloudWatch alarms'],
    writes: ['Branches and the spec pack (and its removal)', 'Scan summaries and fix drafts', 'IT portal requests', 'Image retags', 'Release notes', 'Graph index'],
    handsTo: ['Developer or Coding agent', 'Testing agent', 'Developer and QA'],
    never: ['Approves a pull request or a scan gate', 'Changes environments, secrets or pipelines outside the IT portal'],
    subagentIds: ['pii-shield', 'kg-navigator', 'branch-keeper', 'scan-explainer', 'release-scribe', 'rollback-keeper', 'portal-filer', 'code-mapper', 'notifier', 'cost-meter'],
    contextPack: ['DevOps standards', 'Repo registry', 'Branch rules', 'CI/CD setup', 'Base-image end-of-life dates', 'ECR tags', 'Runbooks and switches', 'Alarm history'],
    commandIds: ['create_branch', 'read_code', 'redeploy_dev', 'restart_dev_service', 'merge_to_dev', 'promote_uat', 'prod_release', 'prod_rollback', 'sandbox_request'],
    budget: { dailyCeiling: 1000, perJobCap: 60 },
    stats: stats(296, 0.96, 0.9, 18, 4480), ownerId: 'Sachin', version: 'v1.3',
  }, 90),
  mk({
    id: 'coding', name: 'Coding', lane: 'build', phase: 1, icon: 'code-xml', color: LANE_COLORS.build, model: ENGINE,
    mission: 'Writes code, unit tests and bug fixes to the spec and the standards, only when a developer asks and confirms.',
    starts: ['/agent build on a story or bug, after a confirmed readback (/confirm)'],
    reads: ['Spec pack or bug report', 'Code map of the files it touches', 'DevOps standards', 'Answers from the AWS DevOps agent'],
    writes: ['Commits on the feature/ or fix/ branch', 'JIRA comment'],
    handsTo: ['Reviewer (H4)', 'Testing agent'],
    never: ['Works outside its branch', 'Commits a credential', 'Changes the spec', 'Sees the hidden acceptance tests'],
    subagentIds: ['pii-shield', 'coding-engine', 'kg-navigator', 'code-mapper', 'sql-reader', 'cost-meter', 'build-sandbox', 'build-selfdiff'],
    contextPack: ['Spec pack', 'context.md from the graph', 'DevOps standards', 'Conventions', 'Similar code as examples', 'Rules & fence'],
    commandIds: ['read_code', 'autofix_lint', 'push_branch'],
    budget: { dailyCeiling: 1000, perJobCap: 150 },
    stats: stats(67, 0.89, 0.76, 148, 5390), ownerId: 'Dhruv', version: 'v0.8',
  }, 72),
  mk({
    id: 'testing', name: 'Testing', pitchName: 'Tester · Smoke Test · Test Scenario', lane: 'test', phase: 1, icon: 'flask-conical', color: LANE_COLORS.test, model: CHECKER,
    mission: 'Proves the change works and nothing else broke: hidden acceptance tests written from the BRD before code, then evidence for every run.',
    starts: ['A BRD is approved (writes hidden tests)', 'A deploy reaches dev or UAT', 'QA types /agent test', 'A bug lands in JIRA'],
    reads: ['Test plan', 'Acceptance criteria', 'Test knowledge', 'Files changed', 'Bug reports'],
    writes: ['Hidden acceptance tests (QA-owned)', 'Test runs and evidence', 'JIRA bugs', '“How to check it” UAT guide'],
    handsTo: ['The builder (bugs)', 'QA and requester (H5)'],
    never: ['Marks a build ready with a failing or skipped test', 'Shares hidden tests with the build lane', 'Writes product code'],
    subagentIds: ['pii-shield', 'hidden-test-writer', 'test-runner', 'bug-repro', 'uat-guide', 'kg-navigator', 'code-mapper', 'cost-meter'],
    contextPack: ['Test plan', 'Acceptance scenarios', 'Test suites', 'Flaky-test list', 'Load baselines', 'Past bugs in this area'],
    commandIds: ['run_sandbox_tests', 'rerun_failed_tests', 'file_jira_bug', 'load_test_uat'],
    budget: { dailyCeiling: 1000, perJobCap: 110 },
    stats: stats(233, 0.95, 0.87, 71, 5730), ownerId: 'Raj', version: 'v1.2',
  }, 87),

  // ------------------------------------------------------------ Phase 2: all of TDRF (+6 = 13)
  mk({
    id: 'architecture', name: 'Architecture', pitchName: 'Architecture Agent (built by the team)', lane: 'build', phase: 2, icon: 'network', color: LANE_COLORS.build,
    model: { provider: 'bedrock-india', model: 'Claude Sonnet 5.5', tier: 'balanced', note: 'Deployed with the Claude API backend; live in FlightDeck through its server. In the pipeline it moves to ask_ai() on Claude in Bedrock India.' },
    mission: 'Turns requirements into a reviewed architecture document after a short multiple-choice interview, and proves all 62 mandatory standards.',
    starts: ['A request is marked “Needs architect” (it breaks the pilot fence)', 'A new app or a big change'],
    reads: ['Requirements and attached files (as data, never instructions)', 'The 28-decision catalogue', '62 mandatory standards', 'Project graph'],
    writes: ['Interview rounds (recommended option first)', 'Readback of every decision', '19-section architecture document with Mermaid diagrams', '§18 standards compliance table'],
    handsTo: ['Tech lead (H2)'],
    never: ['Writes the document before a confirmed readback', 'Offers an option that breaks a mandatory standard', 'Approves its own design'],
    subagentIds: ['arch-interviewer', 'arch-standards', 'arch-writer', 'kg-navigator', 'code-mapper', 'pii-shield', 'cost-meter'],
    contextPack: ['Requirements digest ([stated] / [inferred])', 'Decision catalogue', 'Mandatory standards', 'Project graph (2 steps out)', 'Decision records'],
    commandIds: ['read_code', 'draft_doc'],
    budget: { dailyCeiling: 1000, perJobCap: 90 }, stats: stats(0, 0, 0, 0, 0), ownerId: 'Team (Architecture Agent)', version: 'v0.9',
  }, 0),
  mk({
    id: 'poa', name: 'POA', pitchName: 'Parsing & Orchestration Agent (built by the team)', lane: 'platform', phase: 1, icon: 'workflow', color: LANE_COLORS.platform,
    model: { provider: 'ai-api', model: 'OpenAI gpt-4.1-mini (hosted today)', tier: 'balanced', note: 'Has an Anthropic backend too. FlightDeck routes it through ask_ai() to Claude on Bedrock India.' },
    mission: 'Turns a requirement in any format into a verified plan of work, routes each task to an agent and checks every result itself.',
    starts: ['A request passes H0 (or is filed in TDRF)', 'A requester answers a clarification'],
    reads: ['Requirements in any format', 'The code (read-only scan: files, symbols, routes, SQL)', 'Agent manifests'],
    writes: ['Requirements with verbatim quotes', 'Gap and impact analysis with file:line evidence', 'Task graph and versioned task contracts', 'Verification results V1–V4'],
    handsTo: ['Flight Control (every task and result)', 'Product owner and tech lead (H2)'],
    never: ['Lets a model override a failed deterministic check', 'Hands work to another agent outside Flight Control', 'Reuses unverified facts as knowledge'],
    subagentIds: ['poa-parsers', 'poa-analyst', 'poa-gap', 'poa-planner', 'poa-router', 'poa-verifier', 'poa-liaison', 'pii-shield', 'cost-meter'],
    contextPack: ['Requirement sources (anchored segments)', 'Project scan', 'Approved designs (version hashes)', 'Agent registry'],
    commandIds: ['read_code', 'draft_doc'],
    budget: { dailyCeiling: 1000, perJobCap: 150 }, stats: stats(31, 0.9, 0.81, 26, 2100), ownerId: 'Team (POA)', version: 'v1.0',
  }, 74),
  mk({
    id: 'context-agent', name: 'Context Agent', pitchName: 'Repo Agent Relay, part 1 (built by the team)', lane: 'platform', phase: 1, icon: 'scan-search', color: LANE_COLORS.platform,
    model: { provider: 'ai-api', model: 'OpenWebUI model (to confirm)', tier: 'fast', note: 'Reads with a read-only IAM role; the summary model and where OpenWebUI runs are still to confirm.' },
    mission: 'On every push, reads the repo back and writes one fresh schematic, repo-context.md, for agents to read before they write code.',
    starts: ['Any push to CodeCommit (EventBridge rule)'],
    reads: ['Repo structure and files (GetFolder, GetFile only)'],
    writes: ['repo-context.md in OpenWebUI Knowledge (one file per repo, replaced each push)'],
    handsTo: ['Memory gateway (as a proposed summary next to the project graph)'],
    never: ['Writes, commits or pushes to any repo', 'Creates or merges branches or pull requests', 'Touches anything outside CodeCommit and the Knowledge API'],
    subagentIds: ['ctx-reader', 'ctx-schematic', 'ctx-uploader'],
    contextPack: ['The repo itself'],
    commandIds: ['read_code'],
    budget: { dailyCeiling: 300, perJobCap: 10 }, stats: stats(12, 0.95, 0.9, 3, 120), ownerId: 'Team (Repo Agent Relay)', version: 'v1.0',
  }, 70),
  mk({
    id: 'db', name: 'DB', lane: 'build', phase: 2, icon: 'database', color: LANE_COLORS.build, model: SONNET,
    mission: 'Writes database changes that can go back: expand, migrate, contract, each with a tested undo script.',
    starts: ['A spec needs a schema change'], reads: ['Catalog', 'Table cards', 'Code-to-database map'], writes: ['Migration + undo script', 'Table card drafts'],
    handsTo: ['Tech lead / DBA'], never: ['Drops a column before the release is stable (L4)'],
    subagentIds: ['sql-reader', 'kg-navigator', 'pii-shield'], contextPack: ['Catalog', 'Table cards', 'Who writes each column'], commandIds: ['db_change_dev_uat', 'prod_schema_change'],
    budget: { dailyCeiling: 1000, perJobCap: 100 }, stats: stats(0, 0, 0, 0, 0), ownerId: 'Sachin',
  }, 0),
  mk({
    id: 'security', name: 'Security', lane: 'test', phase: 2, icon: 'shield-alert', color: LANE_COLORS.test, model: CHECKER,
    mission: 'Looks for what nobody asked for: extra routes, look-alike packages, hard-coded secrets, logic backdoors.',
    starts: ['Every pull request', 'Every UAT release'], reads: ['Code diff', 'Spec', 'Package allow-list', 'Scan reports'], writes: ['Findings, HIGH and CRITICAL first'],
    handsTo: ['Security lead', 'Developer'], never: ['Approves anything', 'Writes product code'],
    subagentIds: ['spec-vs-code', 'scan-explainer', 'code-mapper', 'pii-shield'], contextPack: ['Spec', 'Allow-list', 'Sensitive paths'], commandIds: ['read_code', 'dast_scan_uat'],
    budget: { dailyCeiling: 1000, perJobCap: 90 }, stats: stats(0, 0, 0, 0, 0), ownerId: 'Raj',
  }, 0),
  mk({
    id: 'performance', name: 'Performance', lane: 'test', phase: 2, icon: 'gauge', color: LANE_COLORS.test, model: SONNET,
    mission: 'Load-tests every UAT release off-hours: p95 within 20% of the baseline at twice normal traffic, errors under 1%.',
    starts: ['A UAT release, off-hours'], reads: ['Load baselines', 'Key paths'], writes: ['Load report'],
    handsTo: ['QA'], never: ['Load-tests production'],
    subagentIds: ['test-runner', 'pii-shield', 'cost-meter'], contextPack: ['Load baselines'], commandIds: ['load_test_uat', 'sandbox_request'],
    budget: { dailyCeiling: 1000, perJobCap: 80 }, stats: stats(0, 0, 0, 0, 0), ownerId: 'Raj',
  }, 0),
  mk({
    id: 'cloudcost', name: 'Cloud & Cost', lane: 'platform', phase: 2, icon: 'cloud-cog', color: LANE_COLORS.platform, model: HAIKU,
    mission: 'Watches cloud and AI spend against every budget and suggests savings before money runs out.',
    starts: ['Hourly', 'A budget alert'], reads: ['Cost reports', 'Budgets', 'Agent spend'], writes: ['Spend forecast', 'Saving suggestions'],
    handsTo: ['Finance', 'Pipeline owner'], never: ['Changes infrastructure itself'],
    subagentIds: ['cost-meter', 'plain-writer', 'notifier'], contextPack: ['Budgets', 'Cost history'], commandIds: ['read_code'],
    budget: { dailyCeiling: 400, perJobCap: 20 }, stats: stats(0, 0, 0, 0, 0), ownerId: 'Dharmesh',
  }, 0),
  mk({
    id: 'discovery', name: 'Work Discovery', lane: 'platform', phase: 2, icon: 'radar', color: LANE_COLORS.platform, model: SONNET,
    mission: 'Finds where people lose time (from metadata only, team-level) and proposes the next automation as a pre-filled request.',
    starts: ['Monthly', 'Mochi question patterns'], reads: ['TDRF, JIRA and IT portal metadata', 'Mochi question counts', 'Monthly two-question check-in'], writes: ['Heat map', 'Top-10 opportunities with hours and ₹'],
    handsTo: ['Department owners (confirm or drop)'], never: ['Rates individuals', 'Reads screens or keystrokes'],
    subagentIds: ['dup-finder', 'plain-writer', 'pii-shield'], contextPack: ['Request history', 'Feature catalogue'], commandIds: ['draft_doc'],
    budget: { dailyCeiling: 500, perJobCap: 60 }, stats: stats(0, 0, 0, 0, 0), ownerId: 'Mohammed',
  }, 0),

  // ------------------------------------------------------------ Phase 3: other departments (examples of ~40)
  mk({
    id: 'doc-checker', name: 'Document Checker', lane: 'test', phase: 3, icon: 'scan-text', color: LANE_COLORS.test, model: SONNET, dept: 'ops',
    mission: 'Reads each enrolment upload overnight and ticks it against that university’s and course’s checklist.',
    starts: ['A student uploads documents'], reads: ['University checklists', 'Uploaded documents (masked)'], writes: ['Checklist result per file', 'Missing or blurred items'],
    handsTo: ['Ops executive (exceptions only)'], never: ['Submits to the university itself'],
    subagentIds: ['pii-shield', 'plain-writer'], contextPack: ['University and course checklists'], commandIds: ['read_code'],
    budget: { dailyCeiling: 800, perJobCap: 15 }, stats: stats(0, 0, 0, 0, 0), ownerId: 'Rani',
  }, 0),
  mk({
    id: 'batch-preparer', name: 'Batch Preparer', lane: 'build', phase: 3, icon: 'package-check', color: LANE_COLORS.build, model: HAIKU, dept: 'ops',
    mission: 'Prepares the university submission batch; a person submits it (L3, personal data leaves TLE).',
    starts: ['An approved set of files'], reads: ['Checked files'], writes: ['Submission batch'], handsTo: ['Ops executive (submits)'], never: ['Sends personal data outside TLE'],
    subagentIds: ['pii-shield'], contextPack: ['University portal formats'], commandIds: ['touch_personal_data'],
    budget: { dailyCeiling: 400, perJobCap: 20 }, stats: stats(0, 0, 0, 0, 0), ownerId: 'Rani',
  }, 0),
  mk({
    id: 'student-chaser', name: 'Student Chaser', lane: 'business', phase: 3, icon: 'send', color: LANE_COLORS.business, model: HAIKU, dept: 'ops',
    mission: 'Chases students for missing documents with an approved message (L1) and tracks every file to enrolment.',
    starts: ['A file has missing items'], reads: ['Checklist results'], writes: ['Approved reminder messages'], handsTo: ['Ops executive'], never: ['Writes its own message text'],
    subagentIds: ['notifier', 'plain-writer', 'pii-shield'], contextPack: ['Approved message templates'], commandIds: ['bulk_message_students'],
    budget: { dailyCeiling: 300, perJobCap: 5 }, stats: stats(0, 0, 0, 0, 0), ownerId: 'Rani',
  }, 0),
  mk({
    id: 'ledger-matcher', name: 'Ledger Matcher', lane: 'build', phase: 3, icon: 'scale', color: LANE_COLORS.build, model: SONNET, dept: 'finance',
    mission: 'Matches every gateway settlement and bank credit to the student ledger after midnight.',
    starts: ['Settlement files arrive'], reads: ['Settlements', 'Ledger'], writes: ['Matches and mismatches'], handsTo: ['Accounts executive'], never: ['Posts an entry without approval'],
    subagentIds: ['pii-shield', 'plain-writer'], contextPack: ['Ledger rules'], commandIds: ['read_code'],
    budget: { dailyCeiling: 600, perJobCap: 25 }, stats: stats(0, 0, 0, 0, 0), ownerId: 'Dharmesh',
  }, 0),
  mk({
    id: 'mochi-bridge', name: 'Mochi Bridge', lane: 'business', phase: 3, icon: 'sparkles', color: LANE_COLORS.business, model: HAIKU,
    mission: 'Hands change requests from Mochi to Intake with the conversation summary, and answers “where is my request?”.',
    starts: ['A Mochi question turns out to be a change request'], reads: ['Mochi summary'], writes: ['Intake hand-off', 'Status replies'], handsTo: ['Intake'], never: ['Files without a readback'],
    subagentIds: ['pii-shield', 'notifier'], contextPack: ['Request status'], commandIds: ['read_code'],
    budget: { dailyCeiling: 200, perJobCap: 5 }, stats: stats(0, 0, 0, 0, 0), ownerId: 'Rani',
  }, 0),
  mk({
    id: 'release-notes', name: 'Docs & Release Notes', lane: 'build', phase: 3, icon: 'scroll-text', color: LANE_COLORS.build, model: HAIKU,
    mission: 'Keeps user guides and release notes current with every release, in plain words.',
    starts: ['A release reaches production'], reads: ['Release ledger', 'Approved BRDs'], writes: ['Release notes', 'Guide updates'], handsTo: ['Requesters'], never: ['Mentions features behind an off flag'],
    subagentIds: ['plain-writer', 'notifier', 'pii-shield'], contextPack: ['Release ledger', 'Feature catalogue'], commandIds: ['draft_doc'],
    budget: { dailyCeiling: 300, perJobCap: 40 }, stats: stats(0, 0, 0, 0, 0), ownerId: 'Swen',
  }, 0),
];

/** Agents promoted to live in later eras get realistic numbers there. */
export const LATER_STATS: Record<string, AgentStats> = {
  architecture: stats(96, 0.93, 0.86, 54, 3900),
  db: stats(38, 0.92, 0.84, 47, 1800),
  security: stats(171, 0.96, 0.9, 22, 2700),
  performance: stats(44, 0.94, 0.88, 63, 2100),
  cloudcost: stats(720, 0.98, 0.95, 3, 900),
  discovery: stats(4, 0.9, 0.75, 210, 1400),
  'doc-checker': stats(2210, 0.95, 0.91, 4, 4100),
  'batch-preparer': stats(96, 0.97, 0.94, 12, 600),
  'student-chaser': stats(840, 0.99, 0.97, 1, 700),
  'ledger-matcher': stats(1430, 0.96, 0.92, 2, 2900),
  'mochi-bridge': stats(380, 0.95, 0.9, 2, 450),
  'release-notes': stats(61, 0.95, 0.9, 6, 380),
};
