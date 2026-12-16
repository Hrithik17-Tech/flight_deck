import { describe, expect, it } from 'vitest';
import type { MarketSignal } from './market';
import type { Opportunity } from './opportunity';
import {
  applyGrowthAction,
  canManageGrowth,
  GROWTH_MODE_LABEL,
  GROWTH_STAGE_LABEL,
  growthStage,
  growthWork,
  initialGrowthStates,
  MAX_RUNS_KEPT,
  nextGrowthStep,
  realRunsToday,
  switchedOnText,
  type GrowthAutomation,
  type GrowthContext,
  type GrowthStates,
} from './radarAutomations';
import { DAY, HOUR, istTime } from './time';

const now = istTime(2027, 1, 18, 9);

const auto = (over: Partial<GrowthAutomation> = {}): GrowthAutomation => ({
  id: 'a', when: 'Every day, 7 AM', who: 'scouts', does: 'Reads sources.', tells: ['admin'], mode: 'do', job: 'scan', watches: ['M2', 'M4'], maxPerDay: 2,
  ...over,
});

const idea = (id: string, over: Partial<Opportunity> = {}): Opportunity => ({
  id, title: id, plain: id, kind: 'leak', scout: 'product', signals: ['Q1'], stage: 'scored',
  extraEnrolmentsPerMonth: 0, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'low', buildPeopleDays: 0, runCostPerYear: 0, weeksToProof: 1,
  ...over,
});

const signal = (id: string, watch: MarketSignal['watch']): MarketSignal => ({
  id, watch, tone: 'watch', on: '1 Jan 2027', at: istTime(2027, 1, 1), headline: id, means: 'm', sourceName: 'n', sourceUrl: 'https://example.org',
});

const ctx = (over: Partial<GrowthContext> = {}): GrowthContext => ({ ideas: [], signals: [], now, ...over });

const list = [auto(), auto({ id: 'ask', mode: 'ask', job: 'score', watches: undefined, tells: ['product_owner'] })];
const fresh = (): GrowthStates => initialGrowthStates(list);

describe('who manages Radar automations', () => {
  it('lets board seats and the pipeline owner manage them, not other seats', () => {
    for (const role of ['product_owner', 'manager', 'head_of_tech', 'finance', 'admin'] as const) expect(canManageGrowth(role), role).toBe(true);
    for (const role of ['requester', 'developer', 'qa', 'tech_lead'] as const) expect(canManageGrowth(role), role).toBe(false);
  });

  it('refuses another seat and leaves the state as it was', () => {
    const states = fresh();
    const r = applyGrowthAction(list, states, { type: 'dry_run', id: 'a' }, 'developer', ctx());
    expect(r.error).toMatch(/board/i);
    expect(r.states).toBe(states);
  });
});

describe('every Radar automation starts as a dry run', () => {
  it('starts each one in trial with no runs', () => {
    const states = fresh();
    expect(Object.values(states).map((s) => s.status)).toEqual(['trial', 'trial']);
    expect(Object.values(states).every((s) => s.runs.length === 0)).toBe(true);
  });

  it('records a dry run that changes nothing, and keeps the old state untouched', () => {
    const states = fresh();
    const r = applyGrowthAction(list, states, { type: 'dry_run', id: 'a' }, 'admin', ctx({ signals: [signal('s1', 'M2'), signal('s2', 'M3')] }));
    expect(r.error).toBeUndefined();
    expect(r.run).toMatchObject({ dry: true, result: 'would', at: now, by: 'admin' });
    expect(r.run?.text).toMatch(/^Test: it would .*\. Nothing was changed\.$/);
    expect(r.states.a.runs[0]).toEqual(r.run);
    expect(states.a.runs).toHaveLength(0);
  });

  it('can be switched on only after one dry run', () => {
    const states = fresh();
    const refused = applyGrowthAction(list, states, { type: 'switch_on', id: 'a' }, 'admin', ctx());
    expect(refused.error).toMatch(/test it once first/i);
    const tried = applyGrowthAction(list, states, { type: 'dry_run', id: 'a' }, 'admin', ctx()).states;
    expect(applyGrowthAction(list, tried, { type: 'switch_on', id: 'a' }, 'admin', ctx()).states.a.status).toBe('on');
  });
});

describe('real runs', () => {
  const on = (id: string): GrowthStates => {
    const tried = applyGrowthAction(list, fresh(), { type: 'dry_run', id }, 'admin', ctx()).states;
    return applyGrowthAction(list, tried, { type: 'switch_on', id }, 'admin', ctx()).states;
  };

  it('refuses a real run until it is switched on', () => {
    expect(applyGrowthAction(list, fresh(), { type: 'run', id: 'a' }, 'admin', ctx()).error).toMatch(/switch it on/i);
  });

  it('does a “just do it” run and reports it as done', () => {
    const r = applyGrowthAction(list, on('a'), { type: 'run', id: 'a' }, 'admin', ctx());
    expect(r.run).toMatchObject({ dry: false, result: 'done' });
  });

  it('keeps the approval in “get it ready, then ask”: it asks the people it tells', () => {
    const r = applyGrowthAction(list, on('ask'), { type: 'run', id: 'ask' }, 'admin', ctx({ ideas: [idea('new', { scout: 'market', stage: 'spotted', watches: ['M2'] })] }));
    expect(r.run?.result).toBe('asked');
    expect(r.run?.text).toMatch(/asked PO/);
  });

  it('pauses: a paused automation does no real run, but can still do a dry run', () => {
    const paused = applyGrowthAction(list, on('a'), { type: 'pause', id: 'a' }, 'admin', ctx()).states;
    expect(paused.a.status).toBe('paused');
    expect(applyGrowthAction(list, paused, { type: 'run', id: 'a' }, 'admin', ctx()).error).toMatch(/paused/i);
    expect(applyGrowthAction(list, paused, { type: 'dry_run', id: 'a' }, 'admin', ctx()).run?.dry).toBe(true);
  });

  it('skips a run past the daily cap and tells the owner; a new day starts again', () => {
    const work = { signals: [signal('s1', 'M2')] };
    let states = on('a');
    for (let i = 0; i < 2; i++) states = applyGrowthAction(list, states, { type: 'run', id: 'a' }, 'admin', ctx({ ...work, now: now + i * HOUR })).states;
    expect(realRunsToday(states.a, now + 3 * HOUR)).toBe(2);
    const capped = applyGrowthAction(list, states, { type: 'run', id: 'a' }, 'admin', ctx({ ...work, now: now + 3 * HOUR }));
    expect(capped.run).toMatchObject({ result: 'skipped' });
    expect(capped.run?.text).toMatch(/daily cap of 2/);
    expect(applyGrowthAction(list, capped.states, { type: 'run', id: 'a' }, 'admin', ctx({ ...work, now: now + DAY })).run?.result).toBe('done');
  });

  it('keeps the cap even after many skipped runs push older runs out of the log', () => {
    const work = { signals: [signal('s1', 'M2')] };
    let states = on('a');
    for (let i = 0; i < 2; i++) states = applyGrowthAction(list, states, { type: 'run', id: 'a' }, 'admin', ctx(work)).states;
    for (let i = 0; i < MAX_RUNS_KEPT + 3; i++) states = applyGrowthAction(list, states, { type: 'run', id: 'a' }, 'admin', ctx(work)).states;
    expect(states.a.runs.every((r) => r.result === 'skipped')).toBe(true);
    expect(applyGrowthAction(list, states, { type: 'run', id: 'a' }, 'admin', ctx(work)).run?.result).toBe('skipped');
    // Its first dry run has left the log too, but it can still be switched on again after a pause.
    const paused = applyGrowthAction(list, states, { type: 'pause', id: 'a' }, 'admin', ctx()).states;
    expect(applyGrowthAction(list, paused, { type: 'switch_on', id: 'a' }, 'admin', ctx()).states.a.status).toBe('on');
  });

  it('does not count a run with nothing to do toward the daily cap', () => {
    let states = on('a');
    for (let i = 0; i < 5; i++) states = applyGrowthAction(list, states, { type: 'run', id: 'a' }, 'admin', ctx()).states;
    expect(realRunsToday(states.a, now)).toBe(0);
    expect(applyGrowthAction(list, states, { type: 'run', id: 'a' }, 'admin', ctx({ signals: [signal('s1', 'M2')] })).run?.result).toBe('done');
  });

  it('pauses only an automation that is on, and does not switch on one that already is', () => {
    expect(applyGrowthAction(list, fresh(), { type: 'pause', id: 'a' }, 'admin', ctx()).error).toMatch(/not on/i);
    expect(applyGrowthAction(list, on('a'), { type: 'switch_on', id: 'a' }, 'admin', ctx()).error).toMatch(/already on/i);
  });

  it('keeps the newest runs first, at most 20', () => {
    let states = fresh();
    for (let i = 0; i < MAX_RUNS_KEPT + 5; i++) states = applyGrowthAction(list, states, { type: 'dry_run', id: 'a' }, 'admin', ctx({ now: now + i })).states;
    expect(states.a.runs).toHaveLength(MAX_RUNS_KEPT);
    expect(states.a.runs[0].at).toBe(now + MAX_RUNS_KEPT + 4);
    expect(new Set(states.a.runs.map((r) => r.id)).size).toBe(MAX_RUNS_KEPT);
  });

  it('ignores an automation it does not know', () => {
    const states = fresh();
    expect(applyGrowthAction(list, states, { type: 'dry_run', id: 'nope' }, 'admin', ctx()).states).toBe(states);
  });
});

describe('what each job works on, from the live Radar', () => {
  const window = (days: number) => now + days * DAY;
  const ideas = [
    idea('spotted-out', { scout: 'market', stage: 'spotted', watches: ['M2'], title: 'Rules may change' }),
    idea('spotted-in', { scout: 'product', stage: 'spotted' }),
    idea('picked-bet', { kind: 'bet', scout: 'market', stage: 'board_pick', watches: ['M4'], title: 'Tender desk' }),
    idea('building-bet', { kind: 'bet', scout: 'market', stage: 'building', watches: ['M5'], title: 'Academies' }),
    idea('picked-leak', { stage: 'board_pick', title: 'Heat map' }),
    idea('soon', { kind: 'bet', scout: 'market', watches: ['M8'], windowCloses: window(10), title: 'Soon' }),
    idea('later', { kind: 'bet', scout: 'market', watches: ['M6'], windowCloses: window(60), title: 'Later' }),
    idea('stopped', { stage: 'killed', title: 'Stopped one' }),
  ];
  const c = ctx({ ideas, signals: [signal('s1', 'M2'), signal('s2', 'M4'), signal('s3', 'M3')] });

  it('scan: counts the signals from its own watches, and claims nothing it did not check', () => {
    const w = growthWork(auto({ job: 'scan', watches: ['M2', 'M4'] }), c);
    expect(w.count).toBe(2);
    expect(w.phrase).not.toMatch(/none new/);
  });

  it('acts on each card once: a second run finds nothing new to file', () => {
    const one = [auto({ id: 'f', job: 'file_pick', watches: undefined })];
    const tried = applyGrowthAction(one, initialGrowthStates(one), { type: 'dry_run', id: 'f' }, 'admin', c).states;
    const live = applyGrowthAction(one, tried, { type: 'switch_on', id: 'f' }, 'admin', c).states;
    const first = applyGrowthAction(one, live, { type: 'run', id: 'f' }, 'admin', c);
    expect(first.run?.text).toMatch(/^Done: file 2 board picks/);
    const second = applyGrowthAction(one, first.states, { type: 'run', id: 'f' }, 'admin', c);
    expect(second.run?.text).toMatch(/^Nothing to do: /);
    expect(applyGrowthAction(one, second.states, { type: 'dry_run', id: 'f' }, 'admin', c).run?.text).toMatch(/^Test: nothing to do right now/);
  });

  it('score: only outside cards still waiting to be scored', () => {
    const w = growthWork(auto({ job: 'score', watches: undefined }), c);
    expect(w.count).toBe(1);
    expect(w.phrase).toContain('Rules may change');
  });

  it('fast lane: windows closing within 3 weeks', () => {
    const w = growthWork(auto({ job: 'fast_lane', watches: undefined }), c);
    expect(w.count).toBe(1);
    expect(w.phrase).toContain('Soon');
    expect(w.phrase).not.toContain('Later');
  });

  it('fast lane with nothing close names the next window instead', () => {
    const w = growthWork(auto({ job: 'fast_lane', watches: undefined }), ctx({ ideas: [ideas[6]] }));
    expect(w.count).toBe(0);
    expect(w.phrase).toMatch(/next: Later/);
  });

  it('file pick: every idea the board picked', () => {
    const w = growthWork(auto({ job: 'file_pick', watches: undefined }), c);
    expect(w.count).toBe(2);
    expect(w.phrase).toContain('Tender desk');
    expect(w.phrase).toContain('Heat map');
  });

  it('draft: picked or building bets only, never leaks', () => {
    const w = growthWork(auto({ job: 'draft', watches: undefined }), c);
    expect(w.count).toBe(2);
    expect(w.phrase).not.toContain('Heat map');
  });

  it('lesson: stopped or scaled ideas', () => {
    const w = growthWork(auto({ job: 'lesson', watches: undefined }), c);
    expect(w.count).toBe(1);
    expect(w.phrase).toContain('Stopped one');
  });

  it('a test with nothing to do says so plainly, never “would no …”', () => {
    const one = [auto({ id: 'l', job: 'lesson', watches: undefined })];
    const r = applyGrowthAction(one, initialGrowthStates(one), { type: 'dry_run', id: 'l' }, 'admin', ctx());
    expect(r.run?.text).toBe('Test: nothing to do right now (no test has ended and no bid result came in). Nothing was changed.');
  });

  it('a real run with nothing to do says so plainly', () => {
    const tried = applyGrowthAction([auto({ id: 'l', job: 'lesson', watches: undefined })], initialGrowthStates([auto({ id: 'l', job: 'lesson', watches: undefined })]), { type: 'dry_run', id: 'l' }, 'admin', ctx()).states;
    const live = applyGrowthAction([auto({ id: 'l', job: 'lesson', watches: undefined })], tried, { type: 'switch_on', id: 'l' }, 'admin', ctx()).states;
    const r = applyGrowthAction([auto({ id: 'l', job: 'lesson', watches: undefined })], live, { type: 'run', id: 'l' }, 'admin', ctx());
    expect(r.run?.text).toMatch(/^Nothing to do: /);
  });
});

describe('what a person sees: one plain next step per automation', () => {
  const tried = (): GrowthStates => applyGrowthAction(list, fresh(), { type: 'dry_run', id: 'a' }, 'admin', ctx()).states;
  const switchedOn = (): GrowthStates => applyGrowthAction(list, tried(), { type: 'switch_on', id: 'a' }, 'admin', ctx()).states;
  const paused = (): GrowthStates => applyGrowthAction(list, switchedOn(), { type: 'pause', id: 'a' }, 'admin', ctx()).states;

  it('names the stage: not on yet, tested, on or paused', () => {
    expect(growthStage(fresh().a)).toBe('fresh');
    expect(growthStage(tried().a)).toBe('tested');
    expect(growthStage(switchedOn().a)).toBe('on');
    expect(growthStage(paused().a)).toBe('paused');
    expect(GROWTH_STAGE_LABEL).toEqual({ fresh: 'Not on yet', tested: 'Tested', on: 'On', paused: 'Paused' });
  });

  it('offers one step at a time: test it, switch on, pause, switch on again', () => {
    expect(nextGrowthStep(fresh().a)).toEqual({ type: 'dry_run', label: 'Test it' });
    expect(nextGrowthStep(tried().a)).toEqual({ type: 'switch_on', label: 'Switch on' });
    expect(nextGrowthStep(switchedOn().a)).toEqual({ type: 'pause', label: 'Pause' });
    expect(nextGrowthStep(paused().a)).toEqual({ type: 'switch_on', label: 'Switch on again' });
  });

  it('every offered step is one the rules accept', () => {
    let states = fresh();
    for (let i = 0; i < 4; i++) {
      const r = applyGrowthAction(list, states, { type: nextGrowthStep(states.a).type, id: 'a' }, 'admin', ctx());
      expect(r.error, `step ${i}`).toBeUndefined();
      states = r.states;
    }
    expect(growthStage(states.a)).toBe('on');
  });

  it('says how it acts in plain words', () => {
    expect(GROWTH_MODE_LABEL.do).toBe('Acts on its own');
    expect(GROWTH_MODE_LABEL.ask).toBe('Asks a person first');
  });

  it('says what switching on means, naming who is told or asked', () => {
    expect(switchedOnText(auto({ tells: ['product_owner', 'head_of_tech'] }))).toBe('From now on it does the work and tells PO and Head of Tech.');
    expect(switchedOnText(auto({ mode: 'ask', tells: ['product_owner'] }))).toBe('From now on it gets the work ready and asks PO first.');
  });
});
