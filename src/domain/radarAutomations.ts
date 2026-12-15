import { windowStatus, WATCHES, type MarketSignal } from './market';
import { BOARD_ROLES, type Opportunity, type WatchId } from './opportunity';
import { ROLES } from './roles';
import { fmtDate, istDayStart } from './time';
import type { AutomationMode, AutomationRun, AutomationStatus, Role } from './types';

/**
 * Radar automations: separate from Tech's automations, they only feed the Opportunity Radar.
 * Same rules as every FlightDeck automation:
 *  1. Each starts as a dry run, which says what it would do and changes nothing.
 *  2. It can be switched on only after one dry run.
 *  3. "Get it ready, then ask" keeps the approval: a run asks the people it tells.
 *  4. A daily cap: past it, the run is skipped and the owner is told.
 *  5. Board seats and the pipeline owner manage them; a paused one does no real run.
 *  6. Agents never contact anyone outside TLE: they tell TLE roles only.
 * What a run works on comes from the live Radar (cards, board picks, windows). Pure and immutable.
 */

export type GrowthMemberId = 'scouts' | 'fit-size' | 'board' | 'proposal' | 'pipeline' | 'auditor' | 'win-loss' | 'fc';

/** scan: read outside sources. score: score new cards. fast_lane: closing windows. file_pick: board picks to requests. draft: proposals. lesson: won/lost notes. */
export type GrowthJob = 'scan' | 'score' | 'fast_lane' | 'file_pick' | 'draft' | 'lesson';

export interface GrowthAutomation {
  id: string;
  /** Reads as a schedule or after "When …". */
  when: string;
  who: GrowthMemberId;
  does: string;
  tells: readonly Role[];
  mode: AutomationMode;
  job: GrowthJob;
  /** For scan jobs: the outside watches it reads. */
  watches?: readonly WatchId[];
  maxPerDay: number;
}

export interface GrowthState {
  id: string;
  status: AutomationStatus;
  /** Newest first, at most MAX_RUNS_KEPT. The counters below never depend on this log. */
  runs: readonly AutomationRun[];
  /** Runs ever made, so each run id stays unique even when older runs are dropped. */
  seq: number;
  /** Set by its first dry run; it may be switched on from then on. */
  hasDryRun: boolean;
  /** IST day start of realToday. */
  day: number;
  /** Real runs that did work on that day (skipped and empty runs do not count). */
  realToday: number;
  /** Idea ids a real run already acted on, so each card is filed, nudged or drafted once. */
  handled: readonly string[];
}

export type GrowthStates = Readonly<Record<string, GrowthState>>;

export interface GrowthContext {
  ideas: readonly Opportunity[];
  signals: readonly MarketSignal[];
  now: number;
}

export type GrowthAction = { type: 'dry_run' | 'run' | 'switch_on' | 'pause'; id: string };

export interface GrowthResult {
  states: GrowthStates;
  run?: AutomationRun;
  error?: string;
}

export const MAX_RUNS_KEPT = 20;
export const GROWTH_MANAGERS: readonly Role[] = BOARD_ROLES;
export const GROWTH_MANAGERS_TEXT = `Only the board and the pipeline owner manage Radar automations: ${GROWTH_MANAGERS.map((r) => ROLES[r].short).join(', ')}.`;

export function canManageGrowth(role: Role): boolean {
  return GROWTH_MANAGERS.includes(role);
}

export function initialGrowthStates(list: readonly GrowthAutomation[]): GrowthStates {
  return Object.fromEntries(
    list.map((a): [string, GrowthState] => [a.id, { id: a.id, status: 'trial', runs: [], seq: 0, hasDryRun: false, day: 0, realToday: 0, handled: [] }]),
  );
}

/** Real runs that did work today (IST); a new day starts at zero. */
export function realRunsToday(state: GrowthState, now: number): number {
  return state.day === istDayStart(now) ? state.realToday : 0;
}

// ---------------------------------------------------------------- what a job works on

export interface GrowthWork {
  /** How many things it would act on. */
  count: number;
  /** What it would do, or why there is nothing, in plain words without a full stop. */
  phrase: string;
  /** Idea ids it would act on (empty for scans, which read sources rather than cards). */
  ids: readonly string[];
}

const titles = (xs: readonly Opportunity[]): string => xs.map((x) => x.title).join(', ');
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const ideaWork = (xs: readonly Opportunity[], phrase: string, none: string): GrowthWork =>
  xs.length > 0 ? { count: xs.length, phrase, ids: xs.map((x) => x.id) } : { count: 0, phrase: none, ids: [] };

function scanWork(a: GrowthAutomation, c: GrowthContext): GrowthWork {
  const watches = a.watches ?? [];
  const found = c.signals.filter((s) => watches.includes(s.watch));
  const names = watches.map((w) => `${w} ${WATCHES[w].name.toLowerCase()}`).join(', ');
  return { count: found.length, phrase: `check ${names || 'no sources'}: ${plural(found.length, 'item', 'items')} on file`, ids: [] };
}

function fastLaneWork(c: GrowthContext, fresh: (i: Opportunity) => boolean): GrowthWork {
  const windows = c.ideas
    .filter((i) => i.windowCloses !== undefined && i.stage !== 'killed')
    .map((i) => ({ idea: i, w: windowStatus(i.windowCloses as number, c.now) }))
    .filter((x) => x.w && !x.w.passed)
    .sort((x, y) => (x.idea.windowCloses as number) - (y.idea.windowCloses as number));
  const close = windows.filter((x) => x.w?.fastLane && fresh(x.idea)).map((x) => x.idea);
  if (close.length > 0) return ideaWork(close, `put ${plural(close.length, 'card', 'cards')} in the board’s fast lane: ${titles(close)}`, '');
  const next = windows.find((x) => !x.w?.fastLane);
  return { count: 0, phrase: next ? `no new window closes within 3 weeks; next: ${next.idea.title} on ${fmtDate(next.idea.windowCloses as number)}` : 'no new window closes within 3 weeks', ids: [] };
}

/** What a job would act on now, leaving out cards a real run already handled. */
export function growthWork(a: GrowthAutomation, c: GrowthContext, handled: readonly string[] = []): GrowthWork {
  const fresh = (i: Opportunity): boolean => !handled.includes(i.id);
  const live = c.ideas.filter((i) => i.stage !== 'killed' && fresh(i));
  switch (a.job) {
    case 'scan':
      return scanWork(a, c);
    case 'score': {
      const waiting = live.filter((i) => i.scout === 'market' && i.stage === 'spotted');
      return ideaWork(waiting, `score ${plural(waiting.length, 'card', 'cards')} for a person to check: ${titles(waiting)}`, 'no new outside card is waiting to be scored');
    }
    case 'fast_lane':
      return fastLaneWork(c, fresh);
    case 'file_pick': {
      const picks = live.filter((i) => i.stage === 'board_pick');
      return ideaWork(picks, `file ${plural(picks.length, 'board pick', 'board picks')} as ${picks.length === 1 ? 'a FlightDeck request' : 'FlightDeck requests'}: ${titles(picks)}`, 'the board has not picked anything new');
    }
    case 'draft': {
      const bets = live.filter((i) => i.kind === 'bet' && (i.stage === 'board_pick' || i.stage === 'building'));
      return ideaWork(bets, `draft ${plural(bets.length, 'proposal', 'proposals')} for a person to edit and send: ${titles(bets)}`, 'no picked bet or tender needs a new proposal');
    }
    case 'lesson': {
      const ended = c.ideas.filter((i) => (i.stage === 'scaled' || i.stage === 'killed') && fresh(i));
      return ideaWork(ended, `write the won-or-lost lesson for: ${titles(ended)}`, 'no test has ended and no bid result came in');
    }
  }
}

// ---------------------------------------------------------------- actions

const tellText = (a: GrowthAutomation): string => a.tells.map((r) => ROLES[r].short).join(', ');

interface Outcome {
  run: AutomationRun;
  /** The run did work that counts toward the daily cap. */
  counted: boolean;
  /** Idea ids it acted on. */
  acted: readonly string[];
}

function outcomeOf(a: GrowthAutomation, state: GrowthState, c: GrowthContext, dry: boolean, by: string): Outcome {
  const base = { id: `${a.id}-${state.seq + 1}`, at: c.now, by };
  const work = growthWork(a, c, state.handled);
  const none = { counted: false, acted: [] };
  if (dry) {
    const text = work.count === 0 ? `Dry run: nothing to do; ${work.phrase}.` : `Dry run: would ${work.phrase}.`;
    return { ...none, run: { ...base, dry: true, result: 'would', text } };
  }
  if (work.count === 0) return { ...none, run: { ...base, dry: false, result: 'done', text: `Nothing to do: ${work.phrase}.` } };
  if (realRunsToday(state, c.now) >= a.maxPerDay) {
    return { ...none, run: { ...base, dry: false, result: 'skipped', text: `Skipped: daily cap of ${a.maxPerDay} reached. ${tellText(a)} told.` } };
  }
  const run: AutomationRun = a.mode === 'ask'
    ? { ...base, dry: false, result: 'asked', text: `Got it ready and asked ${tellText(a)}: ${work.phrase}.` }
    : { ...base, dry: false, result: 'done', text: `Done: ${work.phrase}. ${tellText(a)} told.` };
  return { run, counted: true, acted: work.ids };
}

/** The state after one run: the log, the dry-run flag, today's count and the handled cards. */
function afterRun(state: GrowthState, o: Outcome, now: number): GrowthState {
  const day = istDayStart(now);
  return {
    ...state,
    runs: [o.run, ...state.runs].slice(0, MAX_RUNS_KEPT),
    seq: state.seq + 1,
    hasDryRun: state.hasDryRun || o.run.dry,
    day,
    realToday: realRunsToday(state, now) + (o.counted ? 1 : 0),
    handled: o.acted.length > 0 ? [...state.handled, ...o.acted] : state.handled,
  };
}

const withState = (states: GrowthStates, next: GrowthState): GrowthStates => ({ ...states, [next.id]: next });

/** Apply one action for a seat (by: the person, defaulting to the seat). A refused action returns the same states (by reference) and a reason. */
export function applyGrowthAction(list: readonly GrowthAutomation[], states: GrowthStates, action: GrowthAction, role: Role, c: GrowthContext, by: string = role): GrowthResult {
  if (!canManageGrowth(role)) return { states, error: GROWTH_MANAGERS_TEXT };
  const a = list.find((x) => x.id === action.id);
  const state = states[action.id];
  if (!a || !state) return { states };
  switch (action.type) {
    case 'switch_on':
      if (state.status === 'on') return { states, error: `“${a.when}” is already on.` };
      if (!state.hasDryRun) return { states, error: `Do one dry run first: “${a.when}” has not had one yet.` };
      return { states: withState(states, { ...state, status: 'on' }) };
    case 'pause':
      if (state.status !== 'on') return { states, error: `“${a.when}” is not on, so there is nothing to pause.` };
      return { states: withState(states, { ...state, status: 'paused' }) };
    case 'run':
      if (state.status === 'paused') return { states, error: 'It is paused. Switch it on again to run it.' };
      if (state.status !== 'on') return { states, error: 'Switch it on first. Until then it only does dry runs.' };
      break;
    case 'dry_run':
      break;
  }
  const o = outcomeOf(a, state, c, action.type === 'dry_run', by);
  return { states: withState(states, afterRun(state, o, c.now)), run: o.run };
}
