import type { ArchApprovalView, ArchDecision, ArchRound, ArchSession, ArchStatus, GivenAnswer, NewDesignInput } from '../integrations/architectureApi';
import type { RequestItem } from './types';

/**
 * The live Architecture Agent, as plain functions: where a run stands in words, which of its five
 * phases it is in, which requests need it ("Needs architect"), and a design prefilled from a request.
 */

export const ARCHITECTURE_PATH = '/architecture';
export const ARCHITECTURE_NEW_PATH = `${ARCHITECTURE_PATH}/new`;
export const archRunPath = (id: string): string => `${ARCHITECTURE_PATH}/${id}`;
export const archNewFor = (requestId: string): string => `${ARCHITECTURE_NEW_PATH}?from=${encodeURIComponent(requestId)}`;

/** How long the page waits between looks while the agent works. */
export const POLL_MS = 4_000;

/** Badge tones used here (a subset of the design system's). */
export type Tone = 'accent' | 'good' | 'warn' | 'bad';

export interface StatusWords {
  label: string;
  /** Simple view: one plain sentence. */
  plain: string;
  tone: Tone;
}

export const STATUS_WORDS: Readonly<Record<ArchStatus, StatusWords>> = {
  starting: { label: 'Reading the requirements', plain: 'The agent is reading the requirements. Its first questions arrive in a minute or two.', tone: 'accent' },
  working: { label: 'Agent working', plain: 'The agent is working. This page updates on its own; writing the document can take a few minutes.', tone: 'accent' },
  awaiting_input: { label: 'Waiting for your answers', plain: 'The agent has questions. The recommended answer is picked for you: change any you disagree with.', tone: 'warn' },
  completed: { label: 'Document ready', plain: 'The document is written. The tech lead reads it and decides.', tone: 'good' },
  failed: { label: 'Stopped', plain: 'The agent stopped. Press Try again: it picks up where it left off.', tone: 'bad' },
};

export const DECISION_WORDS: Readonly<Record<ArchDecision, StatusWords>> = {
  approved: { label: 'Signed off (H2)', plain: 'The tech lead signed the design off.', tone: 'good' },
  changes_requested: { label: 'Changes asked', plain: 'The tech lead asked for changes. The agent writes a new version.', tone: 'warn' },
  rejected: { label: 'Not approved', plain: 'The tech lead did not approve this design.', tone: 'bad' },
};

/** The badge for a run in a list: the decision wins once there is one. */
export function runBadge(status: ArchStatus, decision: ArchDecision | null): StatusWords {
  return status === 'completed' && decision ? DECISION_WORDS[decision] : STATUS_WORDS[status];
}

export const PHASES = [
  { id: 'digest', label: 'Digest', plain: 'Reads the requirements' },
  { id: 'interview', label: 'Interview', plain: 'Asks what matters' },
  { id: 'readback', label: 'Readback', plain: 'Checks it understood' },
  { id: 'document', label: 'Document', plain: 'Writes the design' },
  { id: 'signoff', label: 'Tech lead (H2)', plain: 'A person decides' },
] as const;
export type PhaseId = (typeof PHASES)[number]['id'];

/** Which phase a run is in, from what the agent has done so far. */
/** A sign-off counts only for the version it was given on: a revised document waits for its own. */
export function approvalFor(approval: ArchApprovalView | undefined, docVersion: number | undefined): ArchApprovalView | undefined {
  return approval && docVersion !== undefined && approval.documentVersion === docVersion ? approval : undefined;
}

/** After a server error the page keeps looking, more slowly each time: 8 s, 16 s, 32 s, then once a minute. */
export function retryDelay(failures: number): number {
  return Math.min(POLL_MS * 2 ** Math.max(1, failures), 60_000);
}

export function phaseOf(status: ArchStatus, session: ArchSession | null): number {
  if (!session) return 0;
  if (approvalFor(session.approval, session.document?.version)?.decision === 'approved') return 5;
  if (session.document) return 4;
  const rounds = session.events.filter((e) => e.type === 'questions');
  if (rounds.some((e) => e.type === 'questions' && e.round.kind === 'readback')) return status === 'working' ? 3 : 2;
  if (rounds.length > 0) return 1;
  return 0;
}

/** A request the pilot fence stopped: it needs a design before anyone builds it. */
export function needsArchitect(r: Pick<RequestItem, 'question' | 'artifacts' | 'status'>): boolean {
  if (r.status === 'closed' || r.status === 'not_taken') return false;
  if (r.question?.fromAgentId === 'architecture') return true;
  return r.artifacts.some((a) => a.kind === 'tdrf_item' && /needs architect/i.test(`${a.preview}\n${a.body ?? ''}`));
}

/** A new design, filled in from a request: its title, what it asks for, and the projects it touches. */
export function designFromRequest(r: Pick<RequestItem, 'key' | 'title' | 'summary' | 'projects' | 'artifacts'>): NewDesignInput {
  const writeUp = r.artifacts.find((a) => a.kind === 'tdrf_item');
  const build = [
    `${r.key}: ${r.title}`,
    '',
    r.summary,
    ...(writeUp ? ['', writeUp.preview, ...(writeUp.body ? ['', writeUp.body] : [])] : []),
  ].join('\n');
  return {
    title: r.title.slice(0, 120),
    ...(/^[A-Z]{2,10}-\d{1,6}$/.test(r.key) ? { requestRef: r.key } : {}),
    build,
    existing: r.projects.map((p) => ({ name: p, description: 'An existing TLE project this request touches.' })),
    constraints: [],
  };
}

// ------------------------------------------------------------------ answering a round

export interface Pick_ {
  selected: string[];
  other: string;
}
export type Picks = Record<string, Pick_>;

/** The recommended option picked for every question, as the agent's own app does. */
export function defaultPicks(round: ArchRound): Picks {
  const out: Picks = {};
  for (const q of round.questions) {
    const rec = q.options.filter((o) => o.recommended).map((o) => o.label);
    out[q.id] = { selected: q.multiSelect ? rec : rec.slice(0, 1), other: '' };
  }
  return out;
}

/** Picks to send, or the first question still unanswered. */
export function answersFrom(round: ArchRound, picks: Picks): { ok: true; answers: GivenAnswer[] } | { ok: false; missing: string } {
  const answers: GivenAnswer[] = [];
  for (const q of round.questions) {
    const p = picks[q.id];
    const other = p?.other.trim() ?? '';
    const selected = p?.selected ?? [];
    if (selected.length === 0 && !other) return { ok: false, missing: q.header || q.id };
    answers.push({ id: q.id, selected, ...(other ? { other } : {}) });
  }
  return { ok: true, answers };
}

/** Picking an option: one per question, or several where the agent allows it. Picking clears "Other". */
export function togglePick(picks: Picks, questionId: string, label: string, multi: boolean): Picks {
  const cur = picks[questionId] ?? { selected: [], other: '' };
  const has = cur.selected.includes(label);
  const selected = multi ? (has ? cur.selected.filter((l) => l !== label) : [...cur.selected, label]) : [label];
  return { ...picks, [questionId]: { selected, other: multi ? cur.other : '' } };
}

/** Writing your own answer: for a single-choice question it replaces the picked option. */
export function setOther(picks: Picks, questionId: string, text: string, multi: boolean): Picks {
  const cur = picks[questionId] ?? { selected: [], other: '' };
  return { ...picks, [questionId]: { selected: multi || !text.trim() ? cur.selected : [], other: text } };
}
