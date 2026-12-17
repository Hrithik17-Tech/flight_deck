import { afterEach, describe, expect, it, vi } from 'vitest';
import { setApiToken } from './api';
import { deleteIdea, loadBoard, moveIdea, readAutomations, readBoard, runJob, type LiveIdea } from './radarApi';

const wireIdea = {
  id: 'pwdu-kit', title: 'PW Digital University launch kit', plain: 'Get it ready.', kind: 'bet', scout: 'market', stage: 'scored', parked: false,
  signals: ['Q1', 'C3'], watches: ['M8', 'X9'], otherSources: [], needsFinanceLine: 'Service fee', windowCloses: '2027-03-31T18:30:00.000Z',
  extraEnrolmentsPerMonth: 0, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'high', buildPeopleDays: 30, runCostPerYear: 300000, weeksToProof: 8,
  sample: true, version: 3, updatedAt: '2026-12-16T00:00:00.000Z',
};
const wireSignal = {
  id: 'pwdu', watch: 'M8', tone: 'opportunity', headline: 'Punjab notifies PWDU', means: 'A close customer.', sourceName: 'X', sourceUrl: 'https://x.in',
  onLabel: '29 Oct 2026', publishedAt: '2026-10-28T18:30:00.000Z', ideaId: 'pwdu-kit', missed: false,
};
const wireRun = {
  id: '7', ideaId: 'pwdu-kit', job: 'size', agent: 'flightdeck-fit-size', status: 'ok', reply: 'About 4 enrolments a month.', task: 'RADAR-pwdu-kit',
  memory: { used: true, text: '[alumni] Jobs table exists.', verdict: 'partial', confidence: 'unconfirmed', projects: [{ project: 'alumni' }], failed: [] },
  durationMs: 9000, by: 'superadmin', at: '2026-12-16T10:00:00.000Z',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  vi.unstubAllGlobals();
  setApiToken(null);
});

describe('reading the live Radar’s board', () => {
  it('turns server rows into Radar cards, signals and runs, dropping ids the app does not know', () => {
    const b = readBoard({ ideas: [wireIdea], signals: [wireSignal], runs: [wireRun] });
    expect(b.ideas[0]).toMatchObject({ id: 'pwdu-kit', signals: ['Q1'], watches: ['M8'], windowCloses: Date.parse('2027-03-31T18:30:00.000Z'), sample: true, version: 3 });
    expect(b.ideas[0]).not.toHaveProperty('needsOutsideDecision');
    expect(b.signals[0]).toEqual({ id: 'pwdu', watch: 'M8', tone: 'opportunity', on: '29 Oct 2026', at: Date.parse('2026-10-28T18:30:00.000Z'), headline: 'Punjab notifies PWDU', means: 'A close customer.', sourceName: 'X', sourceUrl: 'https://x.in', ideaId: 'pwdu-kit' });
    expect(b.runs[0]).toMatchObject({ id: '7', at: Date.parse('2026-12-16T10:00:00.000Z'), memory: { used: true, confidence: 'unconfirmed' } });
  });

  it('keeps good rows when one is bad, and copes with no data at all', () => {
    const b = readBoard({ ideas: [wireIdea, { ...wireIdea, id: 'bad', stage: 'flying' }, null], signals: 'nope', runs: [{ ...wireRun, at: 'not a date' }] });
    expect(b.ideas.map((i) => i.id)).toEqual(['pwdu-kit']);
    expect(b.signals).toEqual([]);
    expect(b.runs).toEqual([]);
    expect(readBoard(null)).toEqual({ ideas: [], signals: [], runs: [] });
  });
});

describe('reading the automations', () => {
  it('keeps each automation, its last run and the schedule, and drops a bad last run only', () => {
    const v = readAutomations({
      automations: [
        { id: 'outside_cards', enabled: true, testedAt: '2026-12-16T10:00:00.000Z', maxCardsPerRun: 3, realRunsToday: 1, testsToday: 2, maxRealRunsPerDay: 3, maxTestsPerDay: 10,
          lastRun: { ...wireRun, ideaId: null, job: 'build_outside', agent: 'flightdeck-card-builder', automation: 'outside_cards', result: { cards: [{ id: 'x-ab12', title: 'X', kind: 'bet' }], skipped: [] } } },
        { id: 'inside_cards', enabled: false, maxCardsPerRun: 3, realRunsToday: 0, testsToday: 0, maxRealRunsPerDay: 3, maxTestsPerDay: 10, lastRun: { nonsense: true } },
        { id: 'rocket', enabled: true },
      ],
      schedule: { configured: true, when: 'once a day at 7:00 AM IST' },
    });
    expect(v.schedule).toEqual({ configured: true, when: 'once a day at 7:00 AM IST' });
    expect(v.automations.map((a) => a.id)).toEqual(['outside_cards', 'inside_cards']);
    expect(v.automations[0]).toMatchObject({ testedAt: Date.parse('2026-12-16T10:00:00.000Z'), lastRun: { job: 'build_outside', result: { cards: [{ title: 'X' }] } } });
    expect(v.automations[1]).not.toHaveProperty('lastRun');
    expect(v.automations[1]).not.toHaveProperty('testedAt');
    expect(readAutomations(null)).toEqual({ automations: [], schedule: { configured: false, when: 'once a day' } });
  });

  it('reads who made a card, a person unless the server says an agent', () => {
    const [mine, built] = readBoard({ ideas: [wireIdea, { ...wireIdea, id: 'b', origin: 'agent' }] }).ideas;
    expect(mine?.origin).toBe('person');
    expect(built?.origin).toBe('agent');
  });
});

describe('calling the live Radar', () => {
  it('deletes a card by its version', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => json({ success: true, data: { deleted: 'pwdu-kit' } }));
    vi.stubGlobal('fetch', fetchMock);
    const card = readBoard({ ideas: [wireIdea] }).ideas[0] as LiveIdea;
    expect(await deleteIdea(card)).toEqual({ ok: true, data: { deleted: 'pwdu-kit' } });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/radar/ideas/pwdu-kit/delete');
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1].body))).toEqual({ version: 3 });
  });

  it('loads the board with the sign-in token', async () => {
    const fetchMock = vi.fn(async () => json({ success: true, data: { ideas: [wireIdea], signals: [], runs: [] } }));
    vi.stubGlobal('fetch', fetchMock);
    setApiToken('fd_token');
    const r = await loadBoard();
    expect(r.ok && r.data.ideas.length).toBe(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/radar/board');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer fd_token');
  });

  it('sends the card’s version with a move, and passes a stale refusal on', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => json({ success: false, error: { code: 'stale', message: 'Reload.' } }, 409));
    vi.stubGlobal('fetch', fetchMock);
    const card = readBoard({ ideas: [wireIdea] }).ideas[0] as LiveIdea;
    const r = await moveIdea(card, 'board_pick');
    expect(r).toEqual({ ok: false, status: 409, code: 'stale', message: 'Reload.' });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1].body))).toEqual({ to: 'board_pick', version: 3 });
  });

  it('asks for a job by name only, and refuses an answer it cannot read', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => json({ success: true, data: { run: { id: 1 } } }));
    vi.stubGlobal('fetch', fetchMock);
    const r = await runJob('pwdu-kit', 'size');
    expect(r).toMatchObject({ ok: false, code: 'bad_answer' });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/radar/ideas/pwdu-kit/run');
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1].body))).toEqual({ job: 'size' });
  });
});
