import { describe, expect, it } from 'vitest';
import type { LiveIdea, LiveRun } from '../../../integrations/radarApi';
import { agentName, fmtSeconds, istToday, jobsFor, latestRunByIdea, latestSizing, prependRun, replaceIdea } from './liveRadar';
import { EMPTY_IDEA, emptySignal, readIdea, readScore, readSignal, scoreFieldsOf } from './liveForms';

const run = (over: Partial<LiveRun>): LiveRun => ({ id: '1', ideaId: 'a', job: 'size', agent: 'flightdeck-fit-size', status: 'ok', reply: 'r', at: 0, ...over });

const idea = (over: Partial<LiveIdea> = {}): LiveIdea => ({
  id: 'a', title: 'A', plain: '', kind: 'leak', scout: 'product', stage: 'scored', signals: [], extraEnrolmentsPerMonth: 1, hoursSavedPerMonth: 0,
  confidence: 'hunch', risk: 'low', buildPeopleDays: 1, runCostPerYear: 0, weeksToProof: 2, sample: true, version: 1, origin: 'person', ...over,
});

describe('the live Radar’s jobs per card', () => {
  it('offers the best job first, and only jobs that fit the stage (as the server checks)', () => {
    expect(jobsFor('spotted', 'leak')).toEqual(['size', 'memory']);
    expect(jobsFor('scored', 'leak')).toEqual(['size', 'propose', 'memory']);
    expect(jobsFor('scored', 'bet')).toEqual(['propose', 'size', 'memory']);
    expect(jobsFor('board_pick', 'gap')).toEqual(['propose', 'memory']);
    expect(jobsFor('testing', 'leak')).toEqual(['lesson', 'memory']);
    expect(jobsFor('killed', 'threat')).toEqual(['lesson', 'memory']);
  });

  it('names agents in people’s words', () => {
    expect(agentName('flightdeck-fit-size')).toBe('Fit & Size');
    expect(agentName(null)).toBe('Project memory');
    expect(agentName('someone-else')).toBe('someone-else');
  });

  it('finds each card’s newest run and newest good sizing', () => {
    const runs = [run({ id: '3', ideaId: 'a', job: 'memory', agent: null }), run({ id: '2', ideaId: 'a', status: 'error' }), run({ id: '1', ideaId: 'a' }), run({ id: '0', ideaId: null, job: 'scan' })];
    expect(latestRunByIdea(runs).get('a')?.id).toBe('3');
    expect(latestRunByIdea(runs).size).toBe(1);
    expect(latestSizing(runs, 'a')?.id).toBe('1');
    expect(latestSizing(runs, 'b')).toBeUndefined();
  });

  it('updates the board without changing the old lists', () => {
    const ideas = [idea(), idea({ id: 'b' })];
    const next = replaceIdea(ideas, idea({ id: 'b', version: 2 }));
    expect(next.map((i) => i.version)).toEqual([1, 2]);
    expect(ideas[1]?.version).toBe(1);
    expect(replaceIdea(ideas, idea({ id: 'c' }))).toHaveLength(3);
    const runs = [run({ id: '1' }), run({ id: '2' })];
    expect(prependRun(runs, run({ id: '2', reply: 'new' }), 5).map((r) => r.id)).toEqual(['2', '1']);
    expect(prependRun(runs, run({ id: '3' }), 2).map((r) => r.id)).toEqual(['3', '1']);
  });

  it('formats seconds and today’s IST date', () => {
    expect(fmtSeconds(12_400)).toBe('12 s');
    expect(fmtSeconds(65_000)).toBe('1 min 5 s');
    expect(istToday(Date.parse('2026-12-16T20:00:00Z'))).toBe('2026-12-17');
  });
});

describe('the live Radar’s forms', () => {
  it('reads a score: whole numbers in range, commas allowed', () => {
    const f = scoreFieldsOf(idea());
    expect(readScore({ ...f, runCostPerYear: '1,50,000' })).toMatchObject({ ok: true, value: { runCostPerYear: 150_000, confidence: 'hunch' } });
    expect(readScore({ ...f, extraEnrolmentsPerMonth: '2.5' })).toEqual({ ok: false, problem: 'Extra enrolments a month: use a whole number.' });
    expect(readScore({ ...f, weeksToProof: '0' })).toMatchObject({ ok: false, problem: expect.stringContaining('Weeks to first proof: between 1') });
    expect(readScore({ ...f, hoursSavedPerMonth: '' }).ok).toBe(false);
  });

  it('reads a new card, keeping optional fields out when empty', () => {
    expect(readIdea(EMPTY_IDEA)).toEqual({ ok: false, problem: 'Give the card a title.' });
    const r = readIdea({ ...EMPTY_IDEA, title: '  Mentors  ', source: 'Alumni app', watches: ['M5'], windowCloses: '2027-02-01' });
    expect(r).toEqual({ ok: true, value: { title: 'Mentors', plain: '', kind: 'leak', scout: 'product', watches: ['M5'], otherSources: ['Alumni app'], windowCloses: '2027-02-01' } });
    expect(readIdea({ ...EMPTY_IDEA, title: 'x'.repeat(121) }).ok).toBe(false);
  });

  it('reads a signal only with a plain https link', () => {
    const base = { ...emptySignal('2026-12-16'), headline: 'Tender', means: 'Bid', sourceName: 'GeM', sourceUrl: 'https://gem.gov.in/t' };
    expect(readSignal(base)).toMatchObject({ ok: true, value: { watch: 'M2', publishedOn: '2026-12-16' } });
    expect(readSignal({ ...base, ideaId: 'tender-desk' })).toMatchObject({ ok: true, value: { ideaId: 'tender-desk' } });
    for (const sourceUrl of ['http://gem.gov.in', 'javascript:alert(1)', 'https://a:b@gem.gov.in', 'gem.gov.in']) {
      expect(readSignal({ ...base, sourceUrl }), sourceUrl).toEqual({ ok: false, problem: 'The link must be a plain https:// address.' });
    }
    expect(readSignal({ ...base, means: ' ' }).ok).toBe(false);
  });
});
