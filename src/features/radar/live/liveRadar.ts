import type { OpportunityKind, OpportunityStage } from '../../../domain/opportunity';
import type { IdeaJob, LiveIdea, LiveRun, RunJob } from '../../../integrations/radarApi';
import { RADAR_AGENTS, shortAgentName } from '../../../integrations/openWebUI';

/**
 * The live Radar's small rules for the page: which agent jobs a card offers at its stage (the server
 * checks the same), and immutable updates to the board. Pure.
 */

export interface JobInfo {
  /** On the button. */
  label: string;
  /** Who does it, in people's words. */
  who: string;
  /** One line for the agents panel and the button's tip. */
  does: string;
  /** Whether Flight Control asks the team's project memory first. */
  memory: boolean;
}

export const JOB_INFO: Readonly<Record<RunJob, JobInfo>> = {
  memory: { label: 'Check project memory', who: 'Project memory', does: 'Asks what TLE’s platform already has for this card, and what would be new. No agent.', memory: true },
  size: { label: 'Size it', who: 'Fit & Size', does: 'Suggests the score inputs: extra enrolments, hours saved, confidence, risk, build days, weeks to proof.', memory: true },
  propose: { label: 'Draft a proposal', who: 'Proposal', does: 'Outlines who it is for, what we offer, why TLE and the first step. A draft for a person to edit and send.', memory: true },
  lesson: { label: 'Write the lesson', who: 'Win/Loss', does: 'Writes what happened, why, and what the next score should learn, from the card’s history.', memory: false },
  scan: { label: 'Ask the Market Scout', who: 'Market Scout', does: 'Reads the open outside signals and says which matter, opportunity or threat, and the card each could feed.', memory: false },
  build_outside: { label: 'Build cards from outside signals', who: 'Card Builder', does: 'Turns outside signals no card uses yet into spotted cards, each naming the signals it comes from.', memory: false },
  find_signals: { label: 'Find outside signals in the news', who: 'News Scout', does: 'Reads public news for the nine outside watches and saves the stories that matter for TLE as outside signals.', memory: false },
  build_inside: { label: 'Build cards from inside TLE', who: 'Card Builder', does: 'Asks project memory where TLE’s own apps are half-built or slow, then turns that into spotted cards.', memory: true },
};

/** Stages each job makes sense in, as on the server (flight_deck_backend src/radar/ideaRules.ts). */
const JOB_STAGES: Readonly<Record<IdeaJob, readonly OpportunityStage[]>> = {
  memory: ['spotted', 'scored', 'board_pick', 'building', 'testing', 'scaled', 'killed'],
  size: ['spotted', 'scored'],
  propose: ['scored', 'board_pick', 'building'],
  lesson: ['testing', 'scaled', 'killed'],
};

/** The one job Simple view offers first at each stage. */
const FIRST_JOB: Readonly<Record<OpportunityStage, IdeaJob>> = {
  spotted: 'size',
  scored: 'size',
  board_pick: 'propose',
  building: 'propose',
  testing: 'lesson',
  scaled: 'lesson',
  killed: 'lesson',
};

/** The jobs a card offers, the best one first. A scored new-business card leads with its proposal. */
export function jobsFor(stage: OpportunityStage, kind: OpportunityKind): IdeaJob[] {
  const first: IdeaJob = stage === 'scored' && kind === 'bet' ? 'propose' : FIRST_JOB[stage];
  const rest = (['size', 'propose', 'lesson', 'memory'] as const).filter((j) => j !== first && JOB_STAGES[j].includes(stage));
  return [first, ...rest];
}

export const SCORABLE: readonly OpportunityStage[] = ['spotted', 'scored', 'board_pick', 'building', 'testing'];

/** "flightdeck-fit-size" → "Fit & Size"; a memory lookup alone has no agent. */
export function agentName(id: string | null): string {
  if (!id) return 'Project memory';
  const agent = RADAR_AGENTS.find((a) => a.id === id);
  return agent ? shortAgentName(agent) : id;
}

/** Runs arrive newest first: the first one per card is its latest. */
export function latestRunByIdea(runs: readonly LiveRun[]): ReadonlyMap<string, LiveRun> {
  const out = new Map<string, LiveRun>();
  for (const r of runs) if (r.ideaId && !out.has(r.ideaId)) out.set(r.ideaId, r);
  return out;
}

/** The newest Fit & Size run for a card, to show beside its score form. */
export function latestSizing(runs: readonly LiveRun[], ideaId: string): LiveRun | undefined {
  return runs.find((r) => r.ideaId === ideaId && r.job === 'size' && r.status === 'ok');
}

export function replaceIdea(ideas: readonly LiveIdea[], next: LiveIdea): LiveIdea[] {
  return ideas.some((i) => i.id === next.id) ? ideas.map((i) => (i.id === next.id ? next : i)) : [...ideas, next];
}

export const MAX_RUNS_SHOWN = 60;

export function prependRun(runs: readonly LiveRun[], run: LiveRun, max: number = MAX_RUNS_SHOWN): LiveRun[] {
  return [run, ...runs.filter((r) => r.id !== run.id)].slice(0, max);
}

/** "12 s" or "1 min 5 s". */
export function fmtSeconds(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** Today in IST as YYYY-MM-DD, for date fields. */
export function istToday(now: number): string {
  return new Date(now + 330 * 60_000).toISOString().slice(0, 10);
}
