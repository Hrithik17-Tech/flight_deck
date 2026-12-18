import { describe, expect, it } from 'vitest';
import {
  applyRadarAction,
  BOARD_SIZE,
  boardTop,
  canDecide,
  firstYearCost,
  isBoardCandidate,
  loopCounts,
  LOOP,
  moveStage,
  proofWeeks,
  rankIdeas,
  scoreOpportunity,
  setParked,
  valuePerYear,
  type Opportunity,
  type RadarRates,
  type ScoreInputs,
} from './opportunity';

const rates: RadarRates = { rupeesPerEnrolment: 14_000, rupeesPerHour: 450, hoursPerPersonDay: 8 };

const inputs = (over: Partial<ScoreInputs> = {}): ScoreInputs => ({
  extraEnrolmentsPerMonth: 0,
  hoursSavedPerMonth: 0,
  confidence: 'measured',
  risk: 'low',
  buildPeopleDays: 0,
  runCostPerYear: 0,
  weeksToProof: 1,
  ...over,
});

const idea = (id: string, over: Partial<Opportunity> = {}): Opportunity => ({
  id,
  title: id,
  plain: `${id} in plain words`,
  kind: 'leak',
  scout: 'product',
  signals: ['Q1'],
  stage: 'scored',
  ...inputs(),
  ...over,
});

describe('value a year', () => {
  it('counts every 10 extra enrolments a month as ₹16.8 lakh a year', () => {
    expect(valuePerYear(inputs({ extraEnrolmentsPerMonth: 10 }), rates)).toBe(1_680_000);
  });

  it('adds hours saved at the rate card’s ₹450 an hour', () => {
    expect(valuePerYear(inputs({ hoursSavedPerMonth: 20 }), rates)).toBe(108_000);
    expect(valuePerYear(inputs({ extraEnrolmentsPerMonth: 4, hoursSavedPerMonth: 20 }), rates)).toBe(780_000);
  });
});

describe('first-year cost', () => {
  it('prices a build day at 8 h × ₹450 and adds a year of agent and cloud cost', () => {
    expect(firstYearCost(inputs({ buildPeopleDays: 10, runCostPerYear: 180_000 }), rates)).toBe(216_000);
  });
});

describe('score', () => {
  it('turns confidence words into 0.8 / 0.5 / 0.3', () => {
    expect(scoreOpportunity(inputs({ confidence: 'measured' }), rates).confidence).toBe(0.8);
    expect(scoreOpportunity(inputs({ confidence: 'estimated' }), rates).confidence).toBe(0.5);
    expect(scoreOpportunity(inputs({ confidence: 'hunch' }), rates).confidence).toBe(0.3);
  });

  it('applies the risk factor 1.0 / 0.8 / 0.5', () => {
    expect(scoreOpportunity(inputs({ risk: 'low' }), rates).riskFactor).toBe(1);
    expect(scoreOpportunity(inputs({ risk: 'medium' }), rates).riskFactor).toBe(0.8);
    expect(scoreOpportunity(inputs({ risk: 'high' }), rates).riskFactor).toBe(0.5);
  });

  it('works out expected ₹, net first year and rank per week to proof', () => {
    const s = scoreOpportunity(
      inputs({ extraEnrolmentsPerMonth: 12, confidence: 'estimated', risk: 'medium', buildPeopleDays: 10, runCostPerYear: 180_000, weeksToProof: 3 }),
      rates,
    );
    expect(s.valuePerYear).toBe(2_016_000);
    expect(s.expectedPerYear).toBe(806_400);
    expect(s.firstYearCost).toBe(216_000);
    expect(s.netFirstYear).toBe(590_400);
    expect(s.rank).toBeCloseTo(196_800, 6);
  });

  it('never divides by less than one week', () => {
    const s = scoreOpportunity(inputs({ hoursSavedPerMonth: 10, weeksToProof: 0 }), rates);
    expect(s.rank).toBeCloseTo(s.netFirstYear, 0);
  });

  it('treats a missing, broken or negative weeks-to-proof as one week, so the ranking stays sane', () => {
    for (const w of [Number.NaN, Number.POSITIVE_INFINITY, -4, 0, 0.5]) expect(proofWeeks(w), String(w)).toBe(1);
    expect(proofWeeks(3)).toBe(3);
    expect(Number.isFinite(scoreOpportunity(inputs({ extraEnrolmentsPerMonth: 2, weeksToProof: Number.NaN }), rates).rank)).toBe(true);
  });

  it('ranks on full precision and rounds only the rupee figures shown', () => {
    const s = scoreOpportunity(inputs({ extraEnrolmentsPerMonth: 0, hoursSavedPerMonth: 1, confidence: 'hunch', risk: 'medium', buildPeopleDays: 0, runCostPerYear: 0, weeksToProof: 7 }), rates);
    expect(s.expectedPerYear).toBe(1_296);
    expect(s.rank).toBeCloseTo(1_296 / 7, 6);
    expect(Number.isInteger(s.expectedPerYear)).toBe(true);
    expect(Number.isInteger(s.netFirstYear)).toBe(true);
    expect(Number.isInteger(s.rank)).toBe(false);
  });
});

describe('this month’s board', () => {
  const ideas = [
    idea('small', { extraEnrolmentsPerMonth: 1 }),
    idea('big', { extraEnrolmentsPerMonth: 9 }),
    idea('blocked', { extraEnrolmentsPerMonth: 50, needsOutsideDecision: 'PhysicsWallah' }),
    idea('parked', { extraEnrolmentsPerMonth: 40, parked: true }),
    idea('building', { extraEnrolmentsPerMonth: 30, stage: 'building' }),
    idea('mid', { extraEnrolmentsPerMonth: 5 }),
    idea('tiny', { extraEnrolmentsPerMonth: 0.5 }),
  ];

  it('shows fewer than 3 when fewer ideas qualify', () => {
    expect(boardTop([idea('only', { extraEnrolmentsPerMonth: 2 }), idea('gone', { stage: 'killed' })], rates).map((i) => i.id)).toEqual(['only']);
    expect(boardTop([], rates)).toEqual([]);
  });

  it('takes the top 3 scored ideas by rank', () => {
    expect(BOARD_SIZE).toBe(3);
    expect(boardTop(ideas, rates).map((i) => i.id)).toEqual(['big', 'mid', 'small']);
  });

  it('keeps out ideas that need an outside decision, are parked or already moved on', () => {
    for (const id of ['blocked', 'parked', 'building']) {
      expect(isBoardCandidate(ideas.find((i) => i.id === id)!)).toBe(false);
    }
    expect(boardTop(ideas, rates).map((i) => i.id)).not.toContain('blocked');
  });

  it('ranks every idea, best first, without changing the list it was given', () => {
    const copy = [...ideas];
    const ranked = rankIdeas(ideas, rates);
    expect(ranked[0].idea.id).toBe('blocked');
    expect(ranked.map((r) => r.score.rank)).toEqual([...ranked.map((r) => r.score.rank)].sort((a, b) => b - a));
    expect(ideas).toEqual(copy);
  });
});

describe('stages', () => {
  it('moves along the loop: spotted → scored → board pick → building → testing → scale', () => {
    let current = idea('x', { stage: 'spotted' });
    for (const to of ['scored', 'board_pick', 'building', 'testing', 'scaled'] as const) {
      const r = moveStage(current, to);
      expect(r.ok, to).toBe(true);
      if (r.ok) current = r.idea;
    }
    expect(current.stage).toBe('scaled');
  });

  it('can kill an idea at any live stage, keeping the lesson', () => {
    for (const from of ['scored', 'board_pick', 'building', 'testing'] as const) {
      expect(moveStage(idea('x', { stage: from }), 'killed').ok, from).toBe(true);
    }
  });

  it('rejects skipped steps and moves out of a final stage', () => {
    expect(moveStage(idea('x', { stage: 'spotted' }), 'building').ok).toBe(false);
    expect(moveStage(idea('x', { stage: 'scored' }), 'testing').ok).toBe(false);
    expect(moveStage(idea('x', { stage: 'scaled' }), 'killed').ok).toBe(false);
    expect(moveStage(idea('x', { stage: 'killed' }), 'scored').ok).toBe(false);
  });

  it('will not pick an idea that waits on an outside decision', () => {
    const r = moveStage(idea('pw', { needsOutsideDecision: 'PhysicsWallah' }), 'board_pick');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/PhysicsWallah/);
  });

  it('returns a new idea and leaves the old one alone', () => {
    const before = idea('x', { stage: 'scored', parked: true });
    const r = moveStage(before, 'board_pick');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.idea).not.toBe(before);
      expect(r.idea.parked).toBe(false);
    }
    expect(before.stage).toBe('scored');
  });

  it('parks only scored ideas', () => {
    const parked = setParked(idea('x'), true);
    expect(parked.parked).toBe(true);
    const building = idea('y', { stage: 'building' });
    expect(setParked(building, true)).toBe(building);
  });
});

describe('the loop strip', () => {
  it('has six steps, the last one holding scale and kill', () => {
    expect(LOOP.map((s) => s.id)).toEqual(['spotted', 'scored', 'board', 'building', 'testing', 'decided']);
    expect(LOOP[5].stages).toEqual(['scaled', 'killed']);
  });

  it('counts ideas per step', () => {
    const c = loopCounts([idea('a', { stage: 'spotted' }), idea('b'), idea('c'), idea('d', { stage: 'killed' }), idea('e', { stage: 'scaled' })]);
    expect(c).toEqual({ spotted: 1, scored: 2, board: 0, building: 0, testing: 0, decided: 2 });
  });
});

describe('board actions', () => {
  const start = [idea('a'), idea('b', { stage: 'building' })];

  it('picks an idea and says so', () => {
    const next = applyRadarAction(start, { type: 'move', id: 'a', to: 'board_pick' }, 'head_of_tech');
    expect(next.ideas.find((i) => i.id === 'a')?.stage).toBe('board_pick');
    expect(next.error).toBeUndefined();
    expect(start[0].stage).toBe('scored');
  });

  it('returns the same list and a reason for a move that is not allowed', () => {
    const next = applyRadarAction(start, { type: 'move', id: 'b', to: 'scaled' }, 'head_of_tech');
    expect(next.ideas).toBe(start);
    expect(next.error).toBeTruthy();
  });

  it('parks and brings back', () => {
    const parked = applyRadarAction(start, { type: 'park', id: 'a', parked: true }, 'finance');
    expect(parked.ideas[0].parked).toBe(true);
    expect(applyRadarAction(parked.ideas, { type: 'park', id: 'a', parked: false }, 'finance').ideas[0].parked).toBe(false);
  });

  it('ignores an unknown idea', () => {
    expect(applyRadarAction(start, { type: 'park', id: 'nope', parked: true }, 'manager').ideas).toBe(start);
  });

  it('refuses every board action from a seat that is not on the board, whatever the screen shows', () => {
    for (const action of [{ type: 'move', id: 'a', to: 'board_pick' }, { type: 'park', id: 'a', parked: true }] as const) {
      const next = applyRadarAction(start, action, 'developer');
      expect(next.ideas).toBe(start);
      expect(next.changed).toBeUndefined();
      expect(next.error).toMatch(/only the board/i);
    }
  });
});

describe('who decides', () => {
  it('lets the board seats decide and keeps builders and testers read-only', () => {
    for (const r of ['product_owner', 'manager', 'head_of_tech', 'finance', 'admin'] as const) expect(canDecide(r), r).toBe(true);
    for (const r of ['developer', 'qa', 'requester', 'tech_lead', 'security', 'cloud'] as const) expect(canDecide(r), r).toBe(false);
  });
});
