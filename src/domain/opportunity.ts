import { ROLES } from './roles';
import type { Role } from './types';

/**
 * Opportunity Radar: Stage 0 "Discover" of the recipe. Scouts spot leaks (people we lose), gaps
 * (demand we can't serve), new business (bets the market scouts find) and threats (moves by others,
 * scored as value protected); each idea is scored in rupees with the Finance rate card; the monthly
 * Opportunity Board picks the top 3; the pipeline builds each in ≤2 weeks; a 30-day test decides.
 * Spec: AIdeathon-2026/Build phase/Opportunity Radar/RADAR-SPEC.md and Outside-In_New-Business-for-TLE.docx.
 * Pure and immutable.
 */

export type OpportunityKind = 'leak' | 'gap' | 'bet' | 'threat';
/** inside: Work Discovery in TLE. product: one per app (Digivarsity, CRM, UMS, LMS). market: outside TLE (M1–M9). */
export type ScoutId = 'inside' | 'product' | 'market';
export type RiskLevel = 'low' | 'medium' | 'high';
export type ConfidenceBasis = 'measured' | 'estimated' | 'hunch';
export type OpportunityStage = 'spotted' | 'scored' | 'board_pick' | 'building' | 'testing' | 'scaled' | 'killed';
export type SignalId = 'Q1' | 'Q2' | 'Q3' | 'Q4' | 'Q5' | 'Q6' | 'Q7' | 'Q8' | 'Q9';
/** The market scout's outside watches (see market.ts). */
export type WatchId = 'M1' | 'M2' | 'M3' | 'M4' | 'M5' | 'M6' | 'M7' | 'M8' | 'M9';

export interface ScoreInputs {
  extraEnrolmentsPerMonth: number;
  hoursSavedPerMonth: number;
  confidence: ConfidenceBasis;
  risk: RiskLevel;
  buildPeopleDays: number;
  /** Agent and cloud rupees for a year of running it. */
  runCostPerYear: number;
  weeksToProof: number;
}

export interface Opportunity extends ScoreInputs {
  id: string;
  title: string;
  /** One plain sentence for Simple view. */
  plain: string;
  kind: OpportunityKind;
  scout: ScoutId;
  /** Baseline SQL signals (Q1–Q9) that found it. */
  signals: readonly SignalId[];
  /** Where it came from when it is not a Digivarsity DB signal, eg TDRF, JIRA, Mochi. */
  otherSources?: readonly string[];
  stage: OpportunityStage;
  parked?: boolean;
  /** Set when someone outside TLE Tech must say yes first, eg PhysicsWallah. */
  needsOutsideDecision?: string;
  /** Market watches (M1–M9) that found it. */
  watches?: readonly WatchId[];
  /** Money not on the rate card yet, eg "Licence fee": scored on rate-card money only until Finance adds a line. */
  needsFinanceLine?: string;
  /** When its outside window closes (a tender, an admission round), in ms. */
  windowCloses?: number;
}

export interface RadarRates {
  rupeesPerEnrolment: number;
  rupeesPerHour: number;
  hoursPerPersonDay: number;
}

export interface OpportunityScore {
  valuePerYear: number;
  confidence: number;
  riskFactor: number;
  expectedPerYear: number;
  firstYearCost: number;
  netFirstYear: number;
  /** Net first year ÷ weeks to first proof (at least one week). */
  rank: number;
}

export interface RankedOpportunity {
  idea: Opportunity;
  score: OpportunityScore;
}

export const MONTHS_A_YEAR = 12;
export const BOARD_SIZE = 3;
export const CONFIDENCE: Readonly<Record<ConfidenceBasis, number>> = { measured: 0.8, estimated: 0.5, hunch: 0.3 };
export const RISK_FACTOR: Readonly<Record<RiskLevel, number>> = { low: 1, medium: 0.8, high: 0.5 };
/** Business owner + Finance sit on the board; the pipeline owner runs it. */
export const BOARD_ROLES: readonly Role[] = ['product_owner', 'manager', 'head_of_tech', 'finance', 'admin'];

/** Who sits on the board, in the words the screen uses. */
export const BOARD_SEATS = BOARD_ROLES.map((r) => ROLES[r].short).join(', ');
export const BOARD_ONLY_REASON = `Only the board decides: ${BOARD_SEATS}.`;

const round = (n: number): number => Math.round(n);
const rawValue = (i: ScoreInputs, r: RadarRates): number =>
  MONTHS_A_YEAR * (i.extraEnrolmentsPerMonth * r.rupeesPerEnrolment + i.hoursSavedPerMonth * r.rupeesPerHour);
const rawCost = (i: ScoreInputs, r: RadarRates): number => i.buildPeopleDays * r.hoursPerPersonDay * r.rupeesPerHour + i.runCostPerYear;

/** Weeks to first proof for ranking: at least one; a missing or broken value counts as one. */
export function proofWeeks(weeks: number): number {
  return Number.isFinite(weeks) ? Math.max(weeks, 1) : 1;
}

export function valuePerYear(i: ScoreInputs, r: RadarRates): number {
  return round(rawValue(i, r));
}

export function firstYearCost(i: ScoreInputs, r: RadarRates): number {
  return round(rawCost(i, r));
}

/** Rupee figures are rounded for display; the rank keeps full precision so near-ties never flip. */
export function scoreOpportunity(i: ScoreInputs, r: RadarRates): OpportunityScore {
  const value = rawValue(i, r);
  const confidence = CONFIDENCE[i.confidence];
  const riskFactor = RISK_FACTOR[i.risk];
  const expected = value * confidence * riskFactor;
  const cost = rawCost(i, r);
  const net = expected - cost;
  return {
    valuePerYear: round(value), confidence, riskFactor, expectedPerYear: round(expected),
    firstYearCost: round(cost), netFirstYear: round(net), rank: net / proofWeeks(i.weeksToProof),
  };
}

export function rankIdeas(ideas: readonly Opportunity[], r: RadarRates): RankedOpportunity[] {
  return ideas.map((idea) => ({ idea, score: scoreOpportunity(idea, r) })).sort((a, b) => b.score.rank - a.score.rank);
}

export function isBoardCandidate(o: Opportunity): boolean {
  return o.stage === 'scored' && !o.parked && !o.needsOutsideDecision;
}

export function boardTop(ideas: readonly Opportunity[], r: RadarRates, size: number = BOARD_SIZE): Opportunity[] {
  return rankIdeas(ideas.filter(isBoardCandidate), r).slice(0, size).map((x) => x.idea);
}

export function canDecide(role: Role): boolean {
  return BOARD_ROLES.includes(role);
}

// ---------------------------------------------------------------- stages

export const STAGE_NEXT: Readonly<Record<OpportunityStage, readonly OpportunityStage[]>> = {
  spotted: ['scored'],
  scored: ['board_pick', 'killed'],
  board_pick: ['building', 'killed'],
  building: ['testing', 'killed'],
  testing: ['scaled', 'killed'],
  scaled: [],
  killed: [],
};

export const STAGE_LABEL: Readonly<Record<OpportunityStage, string>> = {
  spotted: 'Spotted',
  scored: 'Scored',
  board_pick: 'Picked by the board',
  building: 'Building',
  testing: 'In a 30-day test',
  scaled: 'Scaled',
  killed: 'Stopped',
};

export type MoveResult = { ok: true; idea: Opportunity } | { ok: false; reason: string };

export function moveStage(idea: Opportunity, to: OpportunityStage): MoveResult {
  if (!STAGE_NEXT[idea.stage].includes(to)) {
    return { ok: false, reason: `“${idea.title}” can’t go from ${STAGE_LABEL[idea.stage].toLowerCase()} to ${STAGE_LABEL[to].toLowerCase()}.` };
  }
  if (to === 'board_pick' && idea.needsOutsideDecision) {
    return { ok: false, reason: `“${idea.title}” waits for ${idea.needsOutsideDecision} to say yes first.` };
  }
  return { ok: true, idea: { ...idea, stage: to, parked: false } };
}

/** Park keeps a scored idea for next month's board. Other stages are left as they are. */
export function setParked(idea: Opportunity, parked: boolean): Opportunity {
  return idea.stage === 'scored' ? { ...idea, parked } : idea;
}

// ---------------------------------------------------------------- the loop strip

export type LoopStepId = 'spotted' | 'scored' | 'board' | 'building' | 'testing' | 'decided';

export interface LoopStep {
  id: LoopStepId;
  label: string;
  plain: string;
  stages: readonly OpportunityStage[];
}

export const LOOP: readonly LoopStep[] = [
  { id: 'spotted', label: 'Spotted', plain: 'A scout finds a leak or a gap.', stages: ['spotted'] },
  { id: 'scored', label: 'Scored', plain: 'Rupees, cost, weeks to proof, risk.', stages: ['scored'] },
  { id: 'board', label: 'Board pick', plain: 'Business owner + Finance pick 3 a month.', stages: ['board_pick'] },
  { id: 'building', label: 'Building', plain: 'The pipeline builds it in ≤2 weeks.', stages: ['building'] },
  { id: 'testing', label: 'Testing', plain: '30 days, measured by the Auditor.', stages: ['testing'] },
  { id: 'decided', label: 'Scale or kill', plain: 'Grow it, or stop and keep the lesson.', stages: ['scaled', 'killed'] },
];

export function loopCounts(ideas: readonly Opportunity[]): Record<LoopStepId, number> {
  return Object.fromEntries(LOOP.map((s) => [s.id, ideas.filter((i) => s.stages.includes(i.stage)).length])) as Record<LoopStepId, number>;
}

// ---------------------------------------------------------------- board actions

export type RadarAction = { type: 'move'; id: string; to: OpportunityStage } | { type: 'park'; id: string; parked: boolean };

export interface RadarResult {
  ideas: readonly Opportunity[];
  changed?: Opportunity;
  error?: string;
}

/** Apply one board action for a seat. A refused action returns the same list (by reference) and a reason. */
export function applyRadarAction(ideas: readonly Opportunity[], action: RadarAction, role: Role): RadarResult {
  if (!canDecide(role)) return { ideas, error: BOARD_ONLY_REASON };
  const current = ideas.find((i) => i.id === action.id);
  if (!current) return { ideas };
  if (action.type === 'park') {
    const changed = setParked(current, action.parked);
    return changed === current ? { ideas } : { ideas: ideas.map((i) => (i.id === current.id ? changed : i)), changed };
  }
  const r = moveStage(current, action.to);
  if (!r.ok) return { ideas, error: r.reason };
  return { ideas: ideas.map((i) => (i.id === current.id ? r.idea : i)), changed: r.idea };
}
