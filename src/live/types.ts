/**
 * What POA (the Parsing & Orchestration Agent, parsing-agent/ in this repo) returns. Only the fields Live mode reads.
 * POA is the source of truth: FlightDeck shows these as they are and never changes them locally.
 */

export interface PoaMe {
  auth: boolean;
  user?: string | null;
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
  answered: unknown | null;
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
  jira?: { tickets?: unknown; status?: Record<string, unknown> } | null;
  architecture?: { status?: string | null; approved?: boolean | null } | null;
}
