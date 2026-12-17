import type { StatusId, StepId } from '../domain/types';
import type { PoaAsk, PoaFlow, PoaIncident, PoaSummaryRun } from './types';

/**
 * POA's team pipeline in FlightDeck's words. Pure functions: POA data in, what the screens show out.
 * The stage order follows POA's own control room (poa/static/flow.js) so both apps always agree.
 */

/** POA's 13 team steps, in order. The TDRF agent was removed on 16 Dec 2026: POA hands the plan straight to the
 * Architecture agent. */
export const TEAM_STEPS = [
  'Intake', 'Requirements', 'Scope', 'Project', 'Memory', 'Plan', 'Architecture', 'Jira', 'Git', 'Coding',
  'Testing', 'Handoff', 'Delivered',
] as const;

/** The last step: delivered. */
export const DONE_STEP = TEAM_STEPS.length - 1;

const STAGE_TO_STEP: Record<string, number> = {
  // TDRF_CREATED: requests POA recorded before the TDRF agent was removed
  PLANNED: 6, TDRF_CREATED: 6, ARCH_DRAFTED: 6, ARCH_APPROVED: 7, JIRA_CREATED: 8, BRANCHED: 9, CODED: 10,
  REWORK: 9, TESTED: 11, DELIVERED: 12,
  // DEPLOYED: an optional hosting agent put the merged work live (POA completes the request then)
  DEPLOYED: 12,
};

/** Where a request is in the team pipeline, 0–12. */
export function teamIndex(status: string, stage: string | null | undefined, asks: PoaAsk[] = []): number {
  switch (status) {
    case 'CREATED': case 'INTAKE_DONE': case 'INTAKE_REVIEW': return 0;
    case 'AWAITING_CLARIFICATION': return 1;
    case 'REQUIREMENTS_ACCEPTED': return 2;
    case 'AWAITING_REQUESTER': {
      const open = asks.find((a) => a.answered == null && a.blocking);
      if (open?.kind === 'project') return 3;
      if (open?.kind === 'existing') return 4;
      return 2;
    }
    case 'SCOPE_CONFIRMED': return 3;
    case 'PROJECT_CONFIRMED': case 'AWAITING_MEMORY': return 4;
    case 'MEMORY_CHECKED': case 'GAP_ANALYSED': case 'AWAITING_PLAN_APPROVAL': case 'PLAN_INVALID': case 'PLAN_APPROVED':
      return 5;
    case 'COMPLETED': case 'COMPLETED_WITH_ISSUES': return DONE_STEP;
    default: return stage && stage in STAGE_TO_STEP ? STAGE_TO_STEP[stage] : status === 'HANDED_OFF' ? 6 : 0;
  }
}

/** The seven plain stages a requester sees (the same words as POA's request page). */
export const JOURNEY: { label: string; who: string; steps: number[] }[] = [
  { label: 'Understanding your request', who: 'POA', steps: [0, 1, 2, 3] },
  { label: 'Checking what already exists', who: 'Memory agent', steps: [4] },
  { label: 'Planning the work', who: 'POA', steps: [5] },
  { label: 'Designing', who: 'Architecture agent', steps: [6] },
  { label: 'Creating tickets', who: 'Jira agent', steps: [7] },
  { label: 'Building and testing', who: 'Git, Coding and Testing agents', steps: [8, 9, 10] },
  { label: 'Delivered', who: 'Handoff agent', steps: [11, 12] },
];

export function journeyIndex(idx: number): number {
  return Math.max(0, JOURNEY.findIndex((j) => j.steps.includes(idx)));
}

/** FlightDeck's step and status for a POA team step, so StepTrack and StatusPill draw it like any request. */
const TO_FLIGHTDECK: { step: StepId; status: StatusId }[] = [
  { step: 'intake', status: 'captured' },      // 0 Intake
  { step: 'intake', status: 'captured' },      // 1 Requirements (clarification)
  { step: 'h0', status: 'captured' },          // 2 Scope: the requester picks
  { step: 'research', status: 'submitted' },   // 3 Project
  { step: 'research', status: 'submitted' },   // 4 Memory
  { step: 'h1', status: 'tbd' },               // 5 Plan approval
  { step: 'spec', status: 'spec_draft' },      // 6 Architecture
  { step: 'h2', status: 'spec_approved' },     // 7 Jira
  { step: 'branch', status: 'in_jira' },       // 8 Git
  { step: 'build', status: 'in_build' },       // 9 Coding
  { step: 'test', status: 'in_dev' },          // 10 Testing
  { step: 'release', status: 'accepted' },     // 11 Handoff: the pull request waits for a person to merge
  { step: 'close', status: 'closed' },         // 12 Delivered
];

export function flightdeckStep(idx: number, poaStatus: string): { stepId: StepId; status: StatusId } {
  const m = TO_FLIGHTDECK[Math.min(Math.max(idx, 0), TO_FLIGHTDECK.length - 1)];
  if (poaStatus === 'CANCELLED') return { stepId: m.step, status: 'not_taken' };
  return { stepId: m.step, status: m.status };
}

/** The agents of the team pipeline, in the order a request travels, and the team steps each one owns. */
export const TEAM_AGENTS: { id: string; name: string; does: string; steps: number[] }[] = [
  { id: 'poa', name: 'POA', does: 'Understands the request, asks what is needed and plans the work', steps: [0, 1, 2, 3, 5] },
  { id: 'memory', name: 'Memory agent', does: 'Checks what already exists in the code', steps: [4] },
  { id: 'architecture', name: 'Architecture agent', does: 'Designs how it will be built; a person approves', steps: [6] },
  { id: 'jira', name: 'Jira agent', does: 'Creates the tickets; a person says yes to each', steps: [7] },
  { id: 'git', name: 'Git agent', does: 'Creates the branch', steps: [8] },
  { id: 'coding', name: 'Coding agent', does: 'Writes and checks the code', steps: [9] },
  { id: 'testing', name: 'Testing agent', does: 'Tests the change', steps: [10] },
  { id: 'handoff', name: 'Handoff agent', does: 'Opens the pull request; delivered when a person merges it', steps: [11] },
  { id: 'hosting', name: 'Hosting agent', does: 'Optional: puts the merged work live on Vercel and checks the live site', steps: [12] },
];

export type AgentState = 'done' | 'working' | 'waiting' | 'problem' | 'later';

export function agentState(agentId: string, idx: number, flow?: Partial<Pick<PoaFlow, 'incidents'>> | null,
                           waitingForPerson = false): AgentState {
  const a = TEAM_AGENTS.find((x) => x.id === agentId);
  if (!a) return 'later';
  if ((flow?.incidents ?? []).some((i) => i.status === 'open' && i.agent === agentId)) return 'problem';
  const last = Math.max(...a.steps);
  if (idx > last) return 'done';
  if (a.steps.includes(idx)) return waitingForPerson ? 'waiting' : 'working';
  return 'later';
}

/** Who owns the next move for a request handed to the team agents. */
const NEXT_OWNER: Record<string, string> = {
  PLANNED: 'architecture', TDRF_CREATED: 'architecture', ARCH_DRAFTED: 'architecture', ARCH_APPROVED: 'jira',
  JIRA_CREATED: 'git', BRANCHED: 'coding', REWORK: 'coding', CODED: 'testing', TESTED: 'handoff',
  DELIVERED: 'hosting',          // only while POA waits for an optional hosting agent; COMPLETED otherwise
};

const PERSON_WAITS: Record<string, string> = {
  INTAKE_REVIEW: 'Check the uploaded files: POA could not read them reliably',
  AWAITING_CLARIFICATION: 'Answer POA’s questions about the request',
  AWAITING_PLAN_APPROVAL: 'Approve or reject the plan',
  PLAN_INVALID: 'The plan failed its checks: reject it with feedback',
  NEEDS_ATTENTION: 'Blocked tasks need a decision',
};

export interface RightNow {
  who: 'person' | 'agent' | 'none';
  /** Plain headline, e.g. “Waiting for the requester”. */
  title: string;
  detail: string;
}

export function rightNow(run: Pick<PoaSummaryRun, 'status' | 'stage'>, flow?: Partial<PoaFlow> | null): RightNow {
  const asks = flow?.asks ?? [];
  const open = asks.find((a) => a.answered == null && a.blocking);
  const problem = (flow?.incidents ?? []).find((i) => i.status === 'open' && i.severity === 'error');
  if (run.status === 'COMPLETED' || run.status === 'COMPLETED_WITH_ISSUES') {
    return { who: 'none', title: 'Delivered', detail: 'Finished and handed over.' };
  }
  if (run.status === 'CANCELLED') return { who: 'none', title: 'Cancelled', detail: 'This request was stopped.' };
  if (open) return { who: 'person', title: 'Waiting for the requester', detail: open.question };
  if (PERSON_WAITS[run.status]) return { who: 'person', title: 'Waiting for a person', detail: PERSON_WAITS[run.status] };
  if (problem) return { who: 'person', title: `Problem with the ${agentName(problem.agent)}`, detail: `${problem.detail}. ${problem.action}.` };
  if (flow?.blocked_by?.length) {
    return { who: 'agent', title: 'Waiting for shared code', detail: `An older request (${flow.blocked_by.join(', ')}) is changing the same code. This one starts when it is delivered or cancelled.` };
  }
  if (run.status === 'AWAITING_MEMORY') return { who: 'agent', title: 'With the Memory agent', detail: 'Checking what already exists in the code.' };
  if (run.status === 'HANDED_OFF') {
    const owner = NEXT_OWNER[run.stage ?? 'PLANNED'] ?? 'architecture';
    const st = flow?.agent_status?.[owner];
    const arch = run.stage === 'ARCH_DRAFTED' ? 'The architecture is drafted; a person approves the readback.' : '';
    return { who: 'agent', title: `With the ${agentName(owner)}`, detail: st?.message || arch || agentDoes(owner) };
  }
  return { who: 'agent', title: 'With POA', detail: 'Reading and planning the request.' };
}

export function agentName(id: string): string {
  return TEAM_AGENTS.find((a) => a.id === id)?.name ?? (id ? `${id} agent` : 'agent');
}

function agentDoes(id: string): string {
  return TEAM_AGENTS.find((a) => a.id === id)?.does ?? '';
}

/** Problems a person must look at: open, and an error rather than a notice. */
export function needsPerson(incidents: PoaIncident[]): PoaIncident[] {
  return incidents.filter((i) => i.status === 'open' && i.severity === 'error');
}

/** POA writes ISO times; agent statuses and questions carry epoch seconds. */
export function toMillis(t: string | number | null | undefined): number {
  if (t == null || t === '') return 0;
  // Anything before 2001 is a test clock or a missing value, not a real time.
  if (typeof t === 'number') return t < 1e9 ? 0 : t < 1e12 ? t * 1000 : t;
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? 0 : ms;
}

export function ago(t: string | number | null | undefined, now = Date.now()): string {
  const ms = toMillis(t);
  if (!ms) return '';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** A message from the record, in plain words. */
export function messageWords(m: { direction: string; sender: string; receiver: string; type: string; stage: string }): string {
  const from = m.sender === 'poa' ? 'POA' : agentName(m.sender);
  const to = m.receiver === 'poa' ? 'POA' : agentName(m.receiver);
  const what: Record<string, string> = {
    handoff: 'handed over', result: 'reported a result', status: 'sent an update', question: 'asked',
    answer: 'answered', command: 'sent a command', error: 'reported a problem', ack: 'confirmed receipt',
  };
  const stage = m.stage ? ` (${m.stage.replace(/_/g, ' ').toLowerCase()})` : '';
  return `${from} ${what[m.type] ?? m.type} → ${to}${stage}`;
}
