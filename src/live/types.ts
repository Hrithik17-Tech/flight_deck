/**
 * What POA (the Parsing & Orchestration Agent, parsing-agent/ in this repo) returns. Only the fields Live mode reads.
 * POA is the source of truth: FlightDeck shows these as they are and never changes them locally.
 */

export interface PoaMe {
  auth: boolean;
  user?: string | null;
  /** serverless (Vercel): a run only moves while someone calls /step; worker: POA moves it by itself. */
  mode?: 'serverless' | 'worker';
  max_upload_bytes?: number;
  /** Whether POA may read a project folder on its own machine (not on the hosted version). */
  project_scan?: boolean;
  /** Whether POA accepts a FlightDeck sign-in (it checks it with FlightDeck's API), so no POA code is needed. */
  flightdeck_login?: boolean;
}

export interface PoaAgent {
  id: string;
  name: string;
  owner: string;
  connected: boolean;
  stage_minutes?: number;
}

/** One row of GET /api/flow/summary → runs. */
export interface PoaSummaryRun {
  id: string;
  title: string;
  status: string;
  project: string;
  /** The team pipeline stage (poa.msg/v1), e.g. JIRA_CREATED; null before the hand-off. */
  stage: string | null;
  tdrf_id: string;
  requester: string;
  updated_at: string;
}

export interface PoaSummary {
  /** 'team' when new requests go through the team's agents unless told otherwise. */
  default_flow?: string;
  team_runs: number;
  by_status: Record<string, number>;
  with_agents_by_stage: Record<string, number>;
  open_questions: number;
  open_incidents: number;
  incidents_needing_a_person: number;
  agents: PoaAgent[];
  runs: PoaSummaryRun[];
}

/** One row of GET /api/runs. */
export interface PoaRun {
  id: string;
  title: string;
  status: string;
  project_id: string;
  created_at: string;
  updated_at: string;
  cost_usd: number;
  needs_human: string;
  requirements: number;
}

export interface PoaAskOption {
  id: string;
  label: string;
  detail?: string;
}

export interface PoaAskAnswer {
  by: string;
  choices: string[];
  text?: string;
  at?: string | number;
}

export interface PoaAsk {
  id: string;
  kind: string;
  question: string;
  options: PoaAskOption[];
  multi: boolean;
  allow_text: boolean;
  blocking: boolean;
  /** Seconds since the epoch. */
  created_at: number;
  answered: PoaAskAnswer | null;
  reminders?: number;
  /** jira_confirm: ticket_preview / waiting_for; arch_approval: document / ui links; for: who should answer. */
  meta?: {
    for?: string;
    waiting_for?: string;
    /** arch_question: the readback round (confirm the decisions before the document is written). */
    readback?: boolean;
    document?: string;
    ui?: string;
    ticket_preview?: { issue_type?: string; summary?: string; project_key?: string };
  };
  run_id?: string;
  title?: string;
  requester?: string;
}

export interface PoaMessage {
  id: string;
  direction: 'in' | 'out';
  sender: string;
  receiver: string;
  type: string;
  stage: string;
  task_key: string;
  seq: number;
  status: string;
  attempts: number;
  last_error: string;
  created_at: string;
}

export interface PoaIncident {
  id: string;
  run_id: string;
  kind: string;
  severity: string;
  agent: string;
  task_key: string;
  detail: string;
  status: string;
  action: string;
  created_at: string;
  resolved_at: string;
}

export interface PoaAgentStatus {
  state?: string;
  message?: string;
  waiting_on?: string;
  /** Seconds since the epoch. */
  at?: number;
  task_key?: string;
}

/** GET /api/runs/{id}/flow: the team pipeline view of one request. */
export interface PoaFlow {
  request_id: string;
  flow: string;
  tdrf_id: string;
  status: string;
  pipeline_stage: string | null;
  scope?: { selected?: string[]; parked?: string[]; dropped?: string[] } | null;
  asks: PoaAsk[];
  agent_status: Record<string, PoaAgentStatus>;
  messages: PoaMessage[];
  incidents: PoaIncident[];
  locks: string[];
  blocked_by: string[];
  project?: { project?: string; how?: string; product_owner?: string; manager?: string } | null;
  jira?: { tickets?: unknown; created?: { key: string; url?: string }[]; status?: Record<string, { status?: string; assignee?: string }> } | null;
  architecture?: { status?: string | null; approved?: boolean | null; links?: { document?: string; ui?: string } } | null;
}

// ---------------------------------------------------------------- one request in full: GET /api/runs/{id}

export interface PoaCheck {
  name: string;
  status: string;
  detail: string;
}

export interface PoaDocVerification {
  document_id: string;
  filename: string;
  parser: string;
  verdict: string;
  coverage: number | null;
  fidelity: number | null;
  segments: number;
  checks: PoaCheck[];
}

export interface PoaPlanTask {
  key: string;
  title: string;
  type: string;
  requirement_keys: string[];
  depends_on: string[];
}

export interface PoaTask {
  key: string;
  state: string;
  agent_id: string | null;
  attempts: number;
  contract?: { title?: string; type?: string } | null;
  verification?: { status: string; warnings?: string[] } | null;
}

export interface PoaRunDetail {
  run: PoaRun & {
    waiting_for: string;
    approval_mode: string;
    verified: number;
    active_tasks?: number;
    tasks: number;
    failures: number;
    open_failures: number;
  };
  settings: {
    flow?: string;
    channel?: string;
    requester?: string;
    deployment?: { url?: string } | null;
    project_archive?: { source: string; commit?: string } | null;
  };
  error: string;
  intake_verification?: { verdict: string; documents: PoaDocVerification[] } | null;
  requirements?: {
    analysis: { business_problem?: string; requirements: { key: string; title: string; priority?: string }[] };
    clarification_reasons: string[];
  } | null;
  plan?: {
    draft: { solution: { summary: string }; tasks: PoaPlanTask[] };
    approval_reasons: string[];
  } | null;
  change_impact?: unknown;
  tasks: PoaTask[];
  failures: { task_key: string; action: string; detail: string }[];
  decisions: { kind: string; subject: string; actor: string; reason: string; created_at: string }[];
}

// ---------------------------------------------------------------- UI/UX design review: GET /api/runs/{id}/designs

export interface PoaDesignVersion {
  version: number;
  status: string;
  preview_url: string;
  preview_sha256: string;
  parent_version?: number | null;
  feedback?: string;
  regenerations?: number;
  checks: PoaCheck[];
  spec: {
    summary: { objective: string; key_decisions: string[]; major_changes?: string[]; user_workflow?: string[] };
    components: { name: string; approach: string; proposed_behavior: string; existing_ref?: string }[];
    states: { name: string; description: string }[];
    locked_decisions: string[];
    changes_from_previous: string[];
    limitations?: string[];
  };
}

export interface PoaDesignTask {
  task_key: string;
  title: string;
  state: string;
  requirement_keys: string[];
  versions: PoaDesignVersion[];
  awaiting_review: boolean;
  generating: boolean;
  max_iterations: number;
  approved?: { version: number; by: string; at: string } | null;
  waiting_for?: { key: string; state: string }[];
}

/** POST /api/parse: what each parser sub-agent read, checked before anything is stored. */
export interface PoaParsePreview {
  documents: {
    filename: string;
    error?: string;
    parser_name?: string;
    routed?: string;
    bytes?: number;
    segments?: number;
    verification?: PoaDocVerification;
  }[];
}
