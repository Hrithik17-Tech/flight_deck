import { BOARD_SEATS } from '../domain/opportunity';
import type { GrowthAutomation, GrowthMemberId } from '../domain/radarAutomations';

/**
 * Who works on growth, in the order a signal travels, and the Radar automations that move it along.
 * Agents watch, score and draft; people decide and make every outside contact. From the Outside-in
 * paper (section 7).
 */

export interface GrowthMember {
  id: GrowthMemberId;
  name: string;
  /** agent: AI. people: a person or a group of people. rules: Flight Control, plain rules with no AI. */
  kind: 'agent' | 'people' | 'rules';
  /** Its step in the flow; Flight Control has none, it moves cards between steps. */
  step?: string;
  /** A second line under the name, eg which scouts. */
  sub?: string;
  job: string;
  /** What it is allowed to do. */
  may: string;
}

export const GROWTH_CREW: readonly GrowthMember[] = [
  { id: 'scouts', name: 'Scouts', kind: 'agent', step: 'Watch', sub: 'Inside · product · market', job: 'Read TDRF and JIRA, each app’s totals, and public sources (M1–M9), and post signal cards with links.', may: 'Read, and post to the Radar' },
  { id: 'fit-size', name: 'Fit & Size', kind: 'agent', step: 'Score', job: 'Scores each card with the Radar formula and flags money that has no Finance line yet.', may: 'Suggests; a person confirms' },
  { id: 'board', name: 'Opportunity Board', kind: 'people', step: 'Decide', sub: BOARD_SEATS, job: 'Picks 3 a month. A fast lane decides bid or no-bid in 3 working days when a window closes in under 3 weeks.', may: 'Decides' },
  { id: 'proposal', name: 'Proposal', kind: 'agent', step: 'Prepare', job: 'Drafts tender responses, university pitches and employer proposals from our case files.', may: 'Drafts only; never sends' },
  { id: 'pipeline', name: 'The pipeline', kind: 'agent', step: 'Build', job: 'Builds the first version or demo in two weeks or less, as a normal FlightDeck request with gates H0–H6.', may: 'Every gate applies' },
  { id: 'auditor', name: 'Auditor', kind: 'people', step: 'Test', job: 'Measures the 30-day test against the baseline, or records the bid result.', may: 'Decides what counts' },
  { id: 'win-loss', name: 'Win/Loss', kind: 'agent', step: 'Learn', job: 'Writes why we won or lost into the case file, so the next score learns from it.', may: 'Writes to the case file only' },
  { id: 'fc', name: 'Flight Control', kind: 'rules', job: 'Moves each card to the next step, puts closing windows in the fast lane and files board picks as requests.', may: 'Plain rules, no AI' },
];

/** The Radar's own automations, separate from Tech's: each is tested (a dry run) before it goes on (domain/radarAutomations.ts). */
export const GROWTH_AUTOMATIONS: readonly GrowthAutomation[] = [
  { id: 'daily-rules', when: 'Every day, 7 AM', who: 'scouts', does: 'Reads policy and tender sources and posts new signal cards with their links.', tells: ['admin'], mode: 'do', job: 'scan', watches: ['M2', 'M4'], maxPerDay: 1 },
  { id: 'weekly-market', when: 'Every Monday, 8 AM', who: 'scouts', does: 'Competitor, employer and group watch.', tells: ['admin'], mode: 'do', job: 'scan', watches: ['M3', 'M5', 'M8'], maxPerDay: 1 },
  { id: 'monthly-market', when: '1st of each month, 8 AM', who: 'scouts', does: 'Demand, universities, learner voice and unmet demand.', tells: ['admin', 'product_owner'], mode: 'do', job: 'scan', watches: ['M1', 'M6', 'M7', 'M9'], maxPerDay: 1 },
  { id: 'score-card', when: 'When a new signal card is posted', who: 'fit-size', does: 'Scores it with the Radar formula and flags a missing Finance line, for a person to check.', tells: ['admin'], mode: 'ask', job: 'score', maxPerDay: 20 },
  { id: 'fast-lane', when: 'When a window closes in under 3 weeks', who: 'fc', does: 'Moves the card to the board’s fast lane and nudges the board.', tells: ['product_owner', 'head_of_tech'], mode: 'do', job: 'fast_lane', maxPerDay: 5 },
  { id: 'file-pick', when: 'When the board picks an idea', who: 'fc', does: 'Files it as a FlightDeck request, so every gate applies.', tells: ['admin', 'product_owner'], mode: 'do', job: 'file_pick', maxPerDay: 10 },
  { id: 'draft-proposal', when: 'When a picked bet or tender needs a proposal', who: 'proposal', does: 'Drafts it from our case files and past bids, for a person to edit and send.', tells: ['product_owner'], mode: 'ask', job: 'draft', maxPerDay: 5 },
  { id: 'lesson', when: 'When a 30-day test ends or a bid result comes in', who: 'win-loss', does: 'Writes why we won or lost into the case file.', tells: ['admin'], mode: 'do', job: 'lesson', maxPerDay: 10 },
];
