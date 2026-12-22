/**
 * FlightDeck domain model.
 * Every screen, the simulation engine and the seed data speak these types.
 * Words follow the Blueprint (v4, 20 Nov 2026), the jury response (26 Nov 2026)
 * and the Project knowledge graph architecture (30 Nov 2026).
 */

export type ID = string;

// ---------------------------------------------------------------- evolution

/** Where the product is on its roadmap. Drives which agents are live and whether TDRF/JIRA are still used. */
export type Era = 'pilot' | 'scale' | 'company' | 'unified';

/** How FlightDeck relates to TDRF and JIRA in an era. */
export type IntegrationMode = 'connected' | 'synced' | 'native';

export interface EraInfo {
  id: Era;
  phase: 1 | 2 | 3 | 4;
  label: string;
  short: string;
  when: string;
  /** Demo clock start for this era (epoch ms). */
  startsAt: number;
  mode: IntegrationMode;
  agentsTarget: number;
  summary: string;
}

// ---------------------------------------------------------------- organisation

export type DeptId = 'tech' | 'ops' | 'finance' | 'admissions' | 'support' | 'hr';

export interface Department {
  id: DeptId;
  name: string;
  short: string;
  icon: string;
  color: string;
  /** Era from which this department runs its own agent pipeline. */
  ownPipelineFrom: Era;
  /** Its own pipeline, in plain words (the 5-part recipe applied). */
  pipeline: string;
}

export interface Project {
  id: string;            // lowercase_with_underscores, as the DevOps standards require
  name: string;
  dept: DeptId;
  jiraPrefix: string;    // LMS, CRM, FEE …
  components: string[];  // ui/, api/
}

// ---------------------------------------------------------------- people, roles, walls

/** The four walled lanes the jury asked for, plus the platform that runs them. */
export type Lane = 'business' | 'build' | 'test' | 'uat' | 'platform';

export type Role =
  | 'requester'
  | 'product_owner'
  | 'tech_lead'
  | 'developer'
  | 'qa'
  | 'manager'
  | 'head_of_tech'
  | 'finance'
  | 'admin'
  | 'security'
  | 'cloud';

export interface Persona {
  id: ID;
  name: string;
  role: Role;
  title: string;
  dept: DeptId;
  /** Lane whose walls apply to this person. Leadership and platform roles sit outside the lanes. */
  lane: Lane | 'leadership';
  color: string;
  /** One line shown on the persona picker. */
  blurb: string;
  /** Switchable in the demo (false = a colleague who only appears in the data). */
  playable: boolean;
}

export type Permission =
  // requests
  | 'request.create'
  | 'request.viewAll'
  | 'request.hold'
  | 'request.pipelineSwitch'
  // human gates
  | 'gate.H0'
  | 'gate.H1'
  | 'gate.H2.business'
  | 'gate.H2.tech'
  | 'gate.H3'
  | 'gate.H4'
  | 'gate.H5.qa'
  | 'gate.H5.business'
  | 'gate.H6.dev'
  | 'gate.H6.manager'
  // approval levels (command impact)
  | 'level.L2'
  | 'level.L3'
  | 'level.L4.tech'
  | 'level.L4.cloud'
  | 'level.L4.privacy'
  // slash commands
  | 'cmd.build'
  | 'cmd.push'
  | 'cmd.promote'
  | 'cmd.test'
  // agents
  | 'agents.manage'
  | 'agents.pause'
  | 'subagents.manage'
  // money
  | 'budget.view'
  | 'budget.setDept'
  | 'budget.setOrg'
  | 'budget.setAgent'
  // controls
  | 'switches.nonProd'
  | 'switches.prod'
  | 'automations.manage'
  | 'roles.manage'
  // memory
  | 'memory.lessons'
  | 'memory.cards'
  | 'audit.view'
  // walls: who may see what
  | 'see.hiddenTests'
  | 'see.buildPrompts'
  | 'see.codeDiff';

// ---------------------------------------------------------------- approval levels by command impact

export type FactorKey = 'where' | 'undo' | 'data' | 'reach' | 'cost';
export type FactorScore = 0 | 1 | 2 | 3;
export type Level = 0 | 1 | 2 | 3 | 4;
export type Factors = Record<FactorKey, FactorScore>;

export interface Command {
  id: ID;
  label: string;
  /** Plain words: what the agent wants to do. */
  plain: string;
  slash?: string;
  factors: Factors;
  /** Minimum level regardless of the factors (catalogue rule). */
  floor?: Level;
  /** On the owner list: always L4. */
  ownerList?: boolean;
  /** A person can switch this on in advance, making it L1 "do and tell". */
  switchable?: boolean;
  /** Agents allowed to ask for it. */
  agentIds: ID[];
}

export interface LevelResult {
  level: Level;
  /** Level from the factors alone, before floors and switches. */
  factorLevel: Level;
  reasons: string[];
  topFactors: FactorKey[];
  approvers: Role[][];
  atNight: string;
}

// ---------------------------------------------------------------- agents and subagents

export type AgentStatus = 'live' | 'shadow' | 'trial' | 'draft' | 'paused' | 'resting' | 'planned' | 'retired';
export type ModelTier = 'fast' | 'balanced' | 'deep';
export type ModelProvider = 'bedrock-india' | 'ai-api' | 'none';

export interface ModelChoice {
  provider: ModelProvider;
  model: string;
  tier: ModelTier;
  /** Plain note, eg "checker: different settings from the builder". */
  note?: string;
}

export interface AgentStats {
  jobsDone: number;
  /** Share of readbacks that matched the hand-off on the first try (0–1). */
  readbackMatch: number;
  /** Share of jobs accepted without rework (0–1). */
  firstPass: number;
  avgMinutes: number;
  costToday: number;
  costMonth: number;
  tokensMonth: number;
  /** Jobs running right now (derived by the engine). */
  active: number;
}

export interface Agent {
  id: ID;
  name: string;
  /** Name used in the Idea Pitch, if any. */
  pitchName?: string;
  mission: string;
  lane: Lane;
  phase: 1 | 2 | 3;
  status: AgentStatus;
  icon: string;
  color: string;
  model: ModelChoice;
  starts: string[];
  reads: string[];
  writes: string[];
  handsTo: string[];
  never: string[];
  subagentIds: ID[];
  /** What its context pack holds (from the project graph and documents). */
  contextPack: string[];
  /** Command catalogue ids it may ask for. */
  commandIds: ID[];
  budget: { dailyCeiling: number; perJobCap: number };
  stats: AgentStats;
  /** 0–100, earned from evidence. Never lowers an approval level. */
  trust: number;
  ownerId: ID;
  version: string;
  awsRole: string;
  dept: DeptId;
  source: 'seed' | 'built' | 'imported';
  artifactUrl?: string;
  createdAt: number;
}

export type SubagentScope = 'shared' | 'restricted' | 'exclusive';
export type SubagentKind = 'ai' | 'rules' | 'tool';

export interface Subagent {
  id: ID;
  name: string;
  purpose: string;
  icon: string;
  kind: SubagentKind;
  scope: SubagentScope;
  /** Lane it belongs to; 'any' = a common service. */
  lane: Lane | 'any';
  /** Stateless, reads only finished work, holds no lane-private memory: may cross a wall. */
  wallSafe: boolean;
  /** For exclusive subagents: the one main agent that owns it. */
  ownerAgentId?: ID;
  usedBy: ID[];
  model?: ModelChoice;
  tools: string[];
  callsMonth: number;
  costPerCall: number;
  phase: 1 | 2 | 3;
  version: string;
  status: 'live' | 'planned' | 'draft';
}

// ---------------------------------------------------------------- the request pipeline

export type Channel = 'email' | 'gchat' | 'request_app' | 'meeting_notes' | 'mochi' | 'tdrf' | 'jira' | 'codecommit' | 'alarm';
export type Priority = 'low' | 'normal' | 'high' | 'urgent';
export type RequestKind = 'change' | 'bug' | 'question';

/** The 5-part recipe every department pipeline follows. */
export type RecipePhase = 'capture' | 'prepare' | 'decide' | 'do' | 'check';

export type GateId = 'H0' | 'H1' | 'H2' | 'H3' | 'H4' | 'H5' | 'H6';

export type StepId =
  | 'intake'
  | 'h0'
  | 'research'
  | 'h1'
  | 'spec'
  | 'h2'
  | 'branch'
  | 'h3'
  | 'build'
  | 'h4'
  | 'test'
  | 'h5'
  | 'h6'
  | 'release'
  | 'close';

export type StatusId =
  | 'captured'
  | 'submitted'
  | 'tbd'
  | 'open'
  | 'spec_draft'
  | 'spec_approved'
  | 'in_jira'
  | 'branch_ready'
  | 'in_build'
  | 'in_review'
  | 'in_dev'
  | 'in_uat'
  | 'accepted'
  | 'released'
  | 'closed'
  | 'not_taken';

export type StepKind = 'agent' | 'gate' | 'auto';

export interface Signature {
  key: string;          // eg 'business', 'tech', 'qa'
  label: string;        // "Product owner"
  roles: Role[];        // who may sign
  permission: Permission;
}

export interface StepDef {
  id: StepId;
  order: number;
  kind: StepKind;
  label: string;
  plain: string;
  recipe: RecipePhase;
  lane: Lane;
  statusOnEnter: StatusId;
  statusOnExit?: StatusId;
  gate?: GateId;
  signatures?: Signature[];
  agentIds?: ID[];
  /** Typical agent minutes [min, max]. */
  workMinutes?: [number, number];
  /** Typical ₹ for the agent work [min, max]. */
  costRange?: [number, number];
  /** Options a person can pick at this gate (first = carry on). */
  options?: string[];
}

export type StepState = 'readback' | 'working' | 'waiting' | 'question' | 'hold' | 'done';

export type MsgType =
  | 'HANDOFF'
  | 'READBACK'
  | 'CONFIRM'
  | 'CORRECT'
  | 'UNABLE'
  | 'WORKING'
  | 'DONE'
  | 'ACK'
  | 'HOLD'
  | 'RESUME'
  | 'ESCALATE'
  | 'DECISION'
  | 'COMMAND'
  | 'NOTE';

export interface CaseMessage {
  id: ID;
  at: number;
  type: MsgType;
  /** Agent id, persona id or 'fc' (Flight Control). */
  from: string;
  to: string;
  text: string;
  /** Technical detail shown in Expert view (readback fields, versions …). */
  tech?: string;
}

export type ArtifactKind =
  | 'candidates'
  | 'tdrf_item'
  | 'brd'
  | 'mockup'
  | 'spec'
  | 'acceptance'
  | 'hidden_tests'
  | 'test_plan'
  | 'context_pack'
  | 'branch'
  | 'code_diff'
  | 'agent_prompts'
  | 'scan_summary'
  | 'test_report'
  | 'uat_guide'
  | 'release_notes'
  | 'rollback_point';

export interface Artifact {
  id: ID;
  kind: ArtifactKind;
  title: string;
  version: string;
  by: string;           // agent id or persona id
  at: number;
  lane: Lane;
  /** Short preview in plain words. */
  preview: string;
  /** Longer body (markdown-ish plain text). */
  body?: string;
}

export interface GateApproval {
  signatureKey: string;
  personaId: ID;
  role: Role;
  at: number;
  choice: string;
  note?: string;
}

export interface AgentQuestion {
  fromAgentId: ID;
  toRole: Role;
  text: string;
  options?: string[];
  askedAt: number;
}

export interface RequestItem {
  id: ID;
  /** TDRF-1042 while TDRF is in use; FD-#### once FlightDeck is native. */
  key: string;
  title: string;
  summary: string;
  kind: RequestKind;
  dept: DeptId;
  requesterId: ID;
  channel: Channel;
  projects: string[];
  priority: Priority;
  createdAt: number;
  dueAt: number;
  stepId: StepId;
  stepState: StepState;
  stepStartedAt: number;
  /** Agent minutes left in this step (agent steps). */
  workLeft: number;
  workPlanned: number;
  /** ₹ planned for this agent step (spent as the work progresses). */
  stepCost: number;
  status: StatusId;
  approvals: GateApproval[];
  jiraKeys: string[];
  branch?: string;
  pipelineOn: boolean;
  /** People who worked on it: nobody approves their own work. */
  touchedBy: ID[];
  /** Developer who builds it (H3 onwards). */
  builderId?: ID;
  buildWay?: 'A' | 'B';
  /** /agent build posted a readback and waits for /confirm. */
  awaitingConfirm?: boolean;
  cost: number;
  tokens: number;
  nightMinutes: number;
  reworkCount: number;
  messages: CaseMessage[];
  artifacts: Artifact[];
  question?: AgentQuestion;
  /** Scripted for the guided demo: never auto-approved by colleagues. */
  focus: boolean;
  holdReason?: string;
  piiRedacted: number;
  outcome?: string;
  /** Candidate needs found by Intake, waiting for the requester to pick (H0). */
  candidates?: Candidate[];
  /** Earlier key when it came over from TDRF in native mode. */
  legacyKey?: string;
}

export type CandidateTag = 'exists' | 'partly' | 'requested' | 'new';

export interface Candidate {
  id: ID;
  text: string;
  tag: CandidateTag;
  evidence: string;
  picked: boolean;
}

// ---------------------------------------------------------------- approvals by command impact

export type CommandRequestStatus = 'pending' | 'approved' | 'rejected' | 'escalated';

export interface CommandRequest {
  id: ID;
  commandId: ID;
  requestId?: ID;
  /** What exactly, in plain words. */
  detail: string;
  askedBy: string;     // agent id or persona id
  askedAt: number;
  factors: Factors;
  level: Level;
  /** Groups of roles: one signature from each group is needed. */
  needs: Role[][];
  approvals: { personaId: ID; role: Role; at: number }[];
  status: CommandRequestStatus;
  /** Respond-by time; after it the request moves up one level. */
  dueBy: number;
  authorId?: ID;
  cost?: number;
}

// ---------------------------------------------------------------- money

export type BudgetPolicy = 'pause_non_urgent' | 'ask_head' | 'soft_limit';

export interface DeptBudget {
  dept: DeptId;
  monthly: number;
  spentMTD: number;
  policy: BudgetPolicy;
  /** Per-request cap: over it, the request holds and asks. */
  requestCap: number;
  /** Daily spend this month, index 0 = 1st of month. */
  daily: number[];
  topUp?: { amount: number; by: ID; at: number; status: 'pending' | 'approved' | 'rejected' };
}

export interface OrgBudget {
  monthlyCap: number;
  /** Rupees per 1M tokens, blended (₹350 a request ≈ 2M tokens). */
  ratePerMTokens: number;
  /** Ceiling per agent per day (jury response: ₹1,000). */
  agentDailyCeiling: number;
  platformMonthly: number;
  platformSpentMTD: number;
}

// ---------------------------------------------------------------- controls, memory, audit

export type Env = 'dev' | 'uat' | 'master';

export interface AutoFix {
  id: ID;
  label: string;
  undo: string;
  commandId: ID;
}

/** switches[projectId][fixId][env] */
export type SwitchBoard = Record<string, Record<ID, Record<Env, boolean>>>;

// ---------------------------------------------------------------- automations ("when this happens, do that")

/** Something Flight Control watches for. Plain rules, no AI. */
export interface AutomationTrigger {
  id: ID;
  label: string;
  /** Where the event comes from, in plain words (CI/CD, CloudWatch, the scanners, a clock …). */
  source: string;
  icon: string;
  /** Needs a project and an environment. */
  scoped: boolean;
  /** Clock triggers: fires when the demo clock passes this IST hour. */
  atHour?: number;
}

/** One action an automation may take: a catalogue command done by the agent that owns it. */
export interface AutomationAction {
  id: ID;
  label: string;
  /** Past tense for the run log, eg "rolled back to the last good release". */
  done: string;
  /** Command catalogue id; absent for Flight Control's own messages. */
  commandId?: ID;
  factors: Factors;
  floor?: Level;
  switchable?: boolean;
  ownerList?: boolean;
  /** The main agent that does it, or 'fc' for Flight Control itself. */
  agentId: ID;
  /** The subagent the agent uses for it (eg rollback-keeper, notifier). */
  subagentId?: ID;
  /** The environment chosen sets the "where" factor. */
  envScoped: boolean;
  undo?: string;
}

/**
 * do: L0, the agent just does it. do_tell: L1, pre-approved by a person, with an Undo.
 * ask: the agent gets everything ready and asks the level's approver every time.
 */
export type AutomationMode = 'do' | 'do_tell' | 'ask';
export type AutomationStatus = 'trial' | 'on' | 'paused';

export interface AutomationRun {
  id: ID;
  at: number;
  /** A dry run reports what would have happened and changes nothing. */
  dry: boolean;
  result: 'done' | 'asked' | 'would' | 'skipped';
  text: string;
  /** Who started it by hand; absent when the trigger fired on its own. */
  by?: ID;
}

export interface Automation {
  id: ID;
  name: string;
  triggerId: ID;
  actionId: ID;
  /** Project id, or 'all'. */
  project: string;
  env: Env | 'any';
  /** Project and environment in plain words, eg "Fees API · UAT (testing)". */
  scope: string;
  mode: AutomationMode;
  level: Level;
  /** The action's impact factors in this environment (for the approval card in "ask" mode). */
  factors: Factors;
  /** Snapshot taken when it was saved, so a run never depends on a catalogue that changed later. */
  triggerLabel: string;
  actionLabel: string;
  actionDone: string;
  agentId: ID;
  subagentId?: ID;
  commandId?: ID;
  atHour?: number;
  undo?: string;
  /** Roles told on Google Chat when it runs. */
  tell: Role[];
  maxPerDay: number;
  ownerId: ID;
  createdAt: number;
  status: AutomationStatus;
  /** When its first dry run happened (kept even after the run history is trimmed). */
  dryRunAt?: number;
  runs: AutomationRun[];
}

export interface Lesson {
  id: ID;
  text: string;
  fromKey: string;
  proposedBy: ID;
  at: number;
  status: 'proposed' | 'approved' | 'rejected';
  decidedBy?: ID;
}

export interface TableCard {
  table: string;
  project: string;
  meaning: string;
  columns: { name: string; note: string }[];
  rules: string[];
  status: 'approved' | 'draft' | 'needs_review';
  schemaSeen: string;
  approvedBy?: ID;
}

export type ActorKind = 'person' | 'agent' | 'system';

export interface AuditEntry {
  id: ID;
  at: number;
  actor: string;
  actorKind: ActorKind;
  role?: Role;
  action: string;
  target?: string;
  level?: Level;
  result: 'ok' | 'blocked' | 'pending' | 'undone';
  detail?: string;
  /** Engineering control that fired (DPDP evidence, E1–E9). */
  control?: string;
}

export type FeedTone = 'agent' | 'person' | 'system' | 'warn' | 'good' | 'bad';

export interface FeedItem {
  id: ID;
  at: number;
  tone: FeedTone;
  text: string;
  requestId?: ID;
  actor?: string;
}

// ---------------------------------------------------------------- missions (guided demo)

export interface DomainEvent {
  type: string;
  personaId?: ID;
  role?: Role;
  requestId?: ID;
  data?: Record<string, string | number | boolean>;
}

export interface Mission {
  id: ID;
  role: Role | 'everyone';
  title: string;
  plain: string;
  route: string;
  xp: number;
  badge: string;
  /** Completes when an event matches type (and every listed data value). */
  when: { type: string; data?: Record<string, string | number | boolean> };
}

// ---------------------------------------------------------------- preferences

export type ThemePref = 'auto' | 'day' | 'night';
export type Depth = 'simple' | 'expert';

export interface Prefs {
  theme: ThemePref;
  depth: Depth;
  reduceMotion: boolean;
  soundOn: boolean;
  /** Wide screens: the left menu is docked open (true) or hidden (false). */
  sidebar: boolean;
  /** Expert view: the "Under the hood" panel is open (true) or folded to its header (false), on every screen. */
  techOpen: boolean;
}
