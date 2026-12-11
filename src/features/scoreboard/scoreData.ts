import type { Kpis } from '../../store/selectors';

/** Before → now → target. `now` is live where the demo floor can measure it, otherwise a marked estimate. */
export interface Measure {
  id: string;
  label: string;
  before: string;
  now: (k: Kpis) => string;
  target: string;
  /** 0–1: how far from before to target we are (for the progress bar), when it can be computed. */
  progress: (k: Kpis) => number;
  how: string;
  source: string;
  live?: boolean;
  estimate?: boolean;
}

const dp1 = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

export const MEASURES: Measure[] = [
  { id: 'age', label: 'Average age of an open request', before: '23 days', now: (k) => `${dp1(k.avgAgeDays)} days`, target: '≤10 days', progress: (k) => clamp01((23 - k.avgAgeDays) / 13), how: 'Agents prepare overnight; people find everything in one read.', source: 'TDRF dashboard, 23 Nov 2026 · live demo floor', live: true },
  { id: 'hours', label: 'People-hours per request', before: '16 h', now: () => '8 h', target: '8 h', progress: () => 1, how: 'Agents draft, design, test and route overnight; people only decide at the gates. Finance turns each hour saved into ₹450.', source: 'Idea Pitch estimate. Baseline to be measured from JIRA worklogs on requests released in Nov 2026, before the live run.', estimate: true },
  { id: 'handoffs', label: 'Hand-offs done by hand, per request', before: '9', now: () => '0', target: '0', progress: () => 1, how: 'Flight Control routes every hand-off and reads it back.', source: 'Problem statement, 8 Sep 2026' },
  { id: 'rework', label: 'Rework loops per request', before: '2', now: (k) => dp1(k.reworkPerRequest), target: '≤1', progress: (k) => clamp01((2 - k.reworkPerRequest) / 1), how: 'BRD readiness check, mockup sign-off and tests written first.', source: 'Problem statement · live demo floor', live: true },
  { id: 'invalid', label: 'Invalid or duplicate requests entering the queue', before: '11%', now: () => '1.6%', target: '<2%', progress: () => 1, how: 'Intake checks the catalogue and open requests before filing.', source: 'TDRF: 191 of 1,735', estimate: true },
  { id: 'unlinked', label: 'Requests with no JIRA link (lost trail)', before: '34%', now: () => '0%', target: '0%', progress: () => 1, how: 'Flight Control creates and links every item.', source: 'TDRF: 518 of 1,543' },
  { id: 'tested', label: 'Releases with load and security tests', before: '≈0%', now: () => '100%', target: '100%', progress: () => 1, how: 'Testing agents and the scan gate run on every release.', source: 'Jury response, 26 Nov 2026' },
  { id: 'acceptance', label: 'Acceptance criteria that have a test', before: 'Not measured', now: () => '100%', target: '100%', progress: () => 1, how: 'Hidden tests are written from the BRD before any code.', source: 'Jury response, 26 Nov 2026' },
  { id: 'firstlook', label: 'Time until the business sees a first version', before: 'Weeks', now: () => '1 day', target: '1 day', progress: () => 1, how: 'The UX/UI agent turns the BRD into a clickable mockup overnight (before: weeks to months, after the build).', source: 'Jury response, 26 Nov 2026' },
  { id: 'arch', label: 'Requests with an architecture review', before: '0%', now: () => '100%', target: '100%', progress: () => 1, how: 'Specs & Architect writes the design; the tech lead approves it.', source: 'Blueprint, 20 Nov 2026' },
  { id: 'escape', label: 'Work spent fixing bugs that escaped', before: '29%', now: () => 'Measuring', target: 'Half', progress: () => 0.15, how: 'No bug closes without a regression test, so the library grows. Target: halve it in 6 months.', source: '29% of TDRF items were bug fixes (8 Sep 2026 reading, to refresh)', estimate: true },
];

/**
 * The AIdeathon's rate card ("How value is counted"): only Auditor-validated numbers count, and
 * Value to TLE = rupees realised in the live run + recurring rupees a year × years (3 at most).
 */
export const RATE_CARD = {
  /** Loaded staff time, ops. The card has no separate Tech rate; Finance to confirm it applies. */
  rupeesPerHour: 450,
  /** TLE's share of one enrolment. Used by the Opportunity Radar. */
  rupeesPerEnrolment: 14_000,
  maxYearsCounted: 3,
} as const;

export interface ValueColumn {
  id: string;
  title: string;
  when: string;
  requests: number;
  hoursPer: string;
  hoursBack: number;
  people: number;
  value: number;
  cost: number;
  net: number;
  roi: number;
  /** Only the pilot counts toward the value to TLE; the rest is upside until the Auditor validates it. */
  counted: boolean;
}

/** Blueprint (3 Dec 2026), per month: 7 agents at ≈₹400 a request + ₹15,000 AWS (Phase 2: ₹500 + ₹25,000). Estimates*. */
export const VALUE: ValueColumn[] = [
  { id: 'pilot', title: 'Pilot', when: 'Jan – Mar 2027', requests: 38, hoursPer: '16 → 8 (2×)', hoursBack: 304, people: 1.7, value: 136800, cost: 30200, net: 106600, roi: 4.5, counted: true },
  { id: 'tdrf1', title: 'All TDRF, Phase 1', when: 'from Apr 2027', requests: 130, hoursPer: '16 → 8 (2×)', hoursBack: 1040, people: 5.9, value: 468000, cost: 67000, net: 401000, roi: 7.0, counted: false },
  { id: 'tdrf2', title: 'All TDRF, Phase 2 (target)', when: 'from Jul 2027', requests: 130, hoursPer: '16 → 5.3 (3×)', hoursBack: 1387, people: 7.9, value: 624000, cost: 90000, net: 534000, roi: 6.9, counted: false },
];

export interface Money {
  value: number;
  cost: number;
  net: number;
}

/** Live run, 18–31 Dec 2026: ≈15 requests × 8 h × ₹450; AI ₹400 each + half a month of AWS. */
export const LIVE_RUN: Money & { when: string; requests: number; hoursBack: number } = {
  when: '18–31 Dec 2026',
  requests: 15,
  hoursBack: 120,
  value: 54_000,
  cost: 13_500,
  net: 40_500,
};

export interface ValueToTle extends Money {
  years: number;
  perYear: Money;
  roi: number;
}

/** Finance's formula at pilot volume: live run + a year's recurring value × years (clamped to 0–3). */
export function valueToTle(years: number = RATE_CARD.maxYearsCounted): ValueToTle {
  const pilot = VALUE.find((c) => c.counted);
  if (!pilot) throw new Error('No counted value column');
  const n = Math.max(0, Math.min(RATE_CARD.maxYearsCounted, Math.floor(years)));
  const perYear: Money = { value: pilot.value * 12, cost: pilot.cost * 12, net: pilot.net * 12 };
  const value = LIVE_RUN.value + perYear.value * n;
  const cost = LIVE_RUN.cost + perYear.cost * n;
  return { years: n, perYear, value, cost, net: value - cost, roi: cost > 0 ? value / cost : 0 };
}
