import type { Tone } from '../../ui/Badge';

/** POA's own codes in FlightDeck's plain words. Unknown codes are shown as they are, never hidden. */

const STATUS: Record<string, [label: string, tone: Tone]> = {
  RECEIVED: ['Received', 'accent'],
  INTAKE_DONE: ['Reading it', 'accent'],
  AWAITING_INTAKE_REVIEW: ['A file needs a look', 'person'],
  AWAITING_CLARIFICATION: ['FlightDeck has questions', 'person'],
  REQUIREMENTS_ACCEPTED: ['Understood', 'accent'],
  AWAITING_REQUESTER: ['Waiting for an answer', 'person'],
  SCOPE_CONFIRMED: ['What to build: decided', 'accent'],
  PROJECT_CONFIRMED: ['Project: decided', 'accent'],
  AWAITING_MEMORY: ['Checking what exists', 'accent'],
  MEMORY_CHECKED: ['Checked what exists', 'accent'],
  GAP_ANALYSED: ['Planning', 'accent'],
  PLANNED: ['Planned', 'accent'],
  AWAITING_PLAN_APPROVAL: ['Plan waits for approval', 'person'],
  PLAN_INVALID: ['Plan needs a look', 'warn'],
  PLAN_APPROVED: ['Plan approved', 'good'],
  CONTRACTS_ISSUED: ['Work handed out', 'accent'],
  EXECUTING: ['Agents at work', 'accent'],
  HANDED_OFF: ['With the team’s agents', 'accent'],
  VERIFYING: ['Checking the work', 'accent'],
  COMPLETED: ['Done', 'good'],
  DELIVERED: ['Delivered', 'good'],
  DEPLOYED: ['Live', 'good'],
  CANCELLED: ['Cancelled', 'neutral'],
  FAILED: ['Stopped on an error', 'bad'],
};

export function statusLabel(status: string): string {
  return STATUS[status]?.[0] ?? (status ? status.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()) : 'Not seen yet');
}

export function statusTone(status: string): Tone {
  if (STATUS[status]) return STATUS[status]![1];
  return status.startsWith('AWAITING') ? 'person' : 'neutral';
}

export const isOver = (status: string): boolean => ['COMPLETED', 'DELIVERED', 'DEPLOYED', 'CANCELLED'].includes(status);

const KIND: Record<string, string> = {
  scope: 'What to build',
  project: 'Which project',
  existing: 'Already exists',
  agent_question: 'An agent asks',
  arch_approval: 'Approve the architecture',
  jira_confirm: 'Confirm the tickets',
  clarification: 'FlightDeck’s questions',
  intake_review: 'A file FlightDeck could not read well',
  plan_approval: 'Approve the plan',
  design_review: 'Review a design',
  ui_review: 'Approve the screens',
  ui_failed: 'The screens could not be drawn',
  blocked_task: 'A task is stuck',
  manual_verification: 'Check it by hand',
};

export const kindLabel = (kind: string): string => KIND[kind] ?? kind.replace(/_/g, ' ');

const DECISION: Record<string, string> = {
  approve: 'Approve',
  reject: 'Reject with feedback',
  changes: 'Ask for changes',
  retry: 'Try again',
  reassign: 'Give to another agent',
  cancel: 'Cancel it',
  accept: 'Accept',
  continue: 'Continue',
  answer: 'Send my answers',
  proceed_with_assumptions: 'Go ahead with assumptions',
};

export const decisionLabel = (d: string): string => DECISION[d] ?? d.replace(/_/g, ' ');

/** Decisions that need the person's words: POA works from them. */
export const needsWords = (d: string): boolean => ['reject', 'changes', 'answer'].includes(d);

/** A good-news decision goes first and green; a stop goes last and red. */
export function decisionVariant(d: string): 'good' | 'danger' | 'secondary' {
  if (['approve', 'accept', 'continue', 'retry'].includes(d)) return 'good';
  if (['cancel', 'reject'].includes(d)) return 'danger';
  return 'secondary';
}

const AGENT: Record<string, string> = {
  poa: 'FlightDeck',
  memory: 'Memory agent',
  architecture: 'Architecture agent',
  jira: 'Jira agent',
  git: 'Git agent',
  coding: 'Coding agent',
  testing: 'Testing agent',
  handoff: 'Handoff agent',
  hosting: 'Hosting agent',
  design: 'UI/UX design agent',
};

export const agentLabel = (a: string): string => AGENT[a] ?? a.replace(/[_-]/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** How long ago, in plain words, for the list. */
export function since(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (!Number.isFinite(s)) return '';
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} d ago`;
}

/**
 * A request's journey, as the person who asked sees it: six steps, each with what happens in it and who acts.
 * POA's many statuses fall into one step each; a cancelled or stopped request keeps the step it reached.
 */
export interface JourneyStep {
  key: 'asked' | 'understand' | 'plan' | 'build' | 'check' | 'done';
  label: string;
  /** What happens in this step, and who acts, in plain words. */
  what: string;
}

export const JOURNEY: readonly JourneyStep[] = [
  { key: 'asked', label: 'Asked', what: 'You describe what you need. FlightDeck reads it, with any files you attach.' },
  { key: 'understand', label: 'Understood', what: 'FlightDeck asks what it must know: what to build first and which project. The person who asked (or a product owner) answers.' },
  { key: 'plan', label: 'Plan approved', what: 'FlightDeck plans the work in tasks. A product owner or a tech lead approves the plan, or rejects it with feedback. Never the person who asked.' },
  { key: 'build', label: 'Built', what: 'The team’s agents work: architecture (a tech lead or the Head of Technology approves it), Jira tickets (a product owner or tech lead confirms), coding and testing.' },
  { key: 'check', label: 'Checked', what: 'The work is checked against what you asked for; a person may be asked to check something by hand.' },
  { key: 'done', label: 'Delivered', what: 'The change is merged and, for an app, put live. The link shows here.' },
];

const STEP_OF: Record<string, JourneyStep['key']> = {
  RECEIVED: 'asked', INTAKE_DONE: 'asked', AWAITING_INTAKE_REVIEW: 'asked',
  AWAITING_CLARIFICATION: 'understand', REQUIREMENTS_ACCEPTED: 'understand', AWAITING_REQUESTER: 'understand',
  SCOPE_CONFIRMED: 'understand', PROJECT_CONFIRMED: 'understand', AWAITING_MEMORY: 'understand', MEMORY_CHECKED: 'understand',
  GAP_ANALYSED: 'plan', PLANNED: 'plan', AWAITING_PLAN_APPROVAL: 'plan', PLAN_INVALID: 'plan',
  PLAN_APPROVED: 'build', CONTRACTS_ISSUED: 'build', EXECUTING: 'build', HANDED_OFF: 'build',
  VERIFYING: 'check',
  COMPLETED: 'done', DELIVERED: 'done', DEPLOYED: 'done',
};

/** Which step a status is in (0-5). A cancelled or failed request: the step of the last status before it. */
export function journeyIndex(status: string, before = ''): number {
  const key = STEP_OF[status] ?? STEP_OF[before] ?? 'asked';
  return JOURNEY.findIndex((s) => s.key === key);
}

/** One line of a request's history, in plain words. */
export function historyText(e: { kind: string; actorName: string; questionKind: string; decision: string; note: string }): { title: string; detail: string } {
  const who = e.actorName || 'Someone';
  switch (e.kind) {
    case 'raised':
      return { title: `${who} sent the request to FlightDeck`, detail: '' };
    case 'answered':
      return { title: `${who} answered “${kindLabel(e.questionKind)}”`, detail: [e.decision, e.note].filter(Boolean).join(' · ') };
    case 'decided': {
      const verb: Record<string, string> = { approve: 'approved', reject: 'rejected', changes: 'asked for changes to', accept: 'accepted', cancel: 'stopped',
        retry: 'asked to retry', continue: 'let continue', answer: 'answered', proceed_with_assumptions: 'let FlightDeck go ahead with assumptions on' };
      const v = verb[e.decision] ?? decisionLabel(e.decision).toLowerCase();
      return { title: `${who} ${v} “${kindLabel(e.questionKind)}”`, detail: e.note };
    }
    case 'cancelled':
      return { title: `${who} cancelled the request`, detail: e.note ? `Reason: ${e.note}` : '' };
    case 'moved':
      return { title: `FlightDeck: ${statusLabel(e.decision)}`, detail: e.note && !/^[A-Z0-9_]+$/.test(e.note) ? e.note : '' };
    default:
      return { title: `${who}: ${e.kind}`, detail: e.note };
  }
}

/** The last decision that sent work back (reject, changes) with its words: the feedback POA works from now. */
export function lastFeedback<T extends { kind: string; decision: string; note: string }>(history: readonly T[]): T | undefined {
  return [...history].reverse().find((e) => e.kind === 'decided' && ['reject', 'changes'].includes(e.decision) && e.note);
}
