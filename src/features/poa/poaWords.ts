import type { Tone } from '../../ui/Badge';

/** POA's own codes in FlightDeck's plain words. Unknown codes are shown as they are, never hidden. */

const STATUS: Record<string, [label: string, tone: Tone]> = {
  RECEIVED: ['Received', 'accent'],
  INTAKE_DONE: ['Reading it', 'accent'],
  AWAITING_INTAKE_REVIEW: ['A file needs a look', 'person'],
  AWAITING_CLARIFICATION: ['POA has questions', 'person'],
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
  clarification: 'POA’s questions',
  intake_review: 'A file POA could not read well',
  plan_approval: 'Approve the plan',
  design_review: 'Review a design',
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
  poa: 'POA',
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
