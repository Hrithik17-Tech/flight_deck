import { afterEach, describe, expect, it, vi } from 'vitest';
import { setApiToken } from './api';
import { decide, loadRun, sendAnswers } from './architectureApi';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const run = { id: 'arch-0a1b2c3d4e', title: 'Exam booking', requestRef: 'TDRF-1065', status: 'awaiting_input', docVersion: 0, decision: null, startedBy: { id: 3, name: 'Kabir Rao' }, createdAt: '2026-12-20T10:00:00.000Z', updatedAt: '2026-12-20T10:01:00.000Z' };
const session = {
  status: 'awaiting_input', waitingForAnswers: true,
  events: [{ type: 'text', text: 'Digest' }, { type: 'questions', round: { title: 'R1', kind: 'interview', questions: [{ id: 'B1', header: 'Shape', question: '?', multiSelect: false, options: [{ label: 'A', description: '', recommended: true }] }] } }],
  openRound: { title: 'R1', kind: 'interview', questions: [{ id: 'B1', header: 'Shape', question: '?', multiSelect: false, options: [{ label: 'A', description: '', recommended: true }] }] },
};

afterEach(() => {
  vi.unstubAllGlobals();
  setApiToken(null);
});

describe('the Architecture Agent through FlightDeck’s API', () => {
  it('reads a run and its open round', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ success: true, data: { run, session, can: { answer: true, revise: false, retry: false, decide: false, decideWhy: 'Only the tech lead…' } } })));
    const r = await loadRun(run.id);
    expect(r.ok && r.data.session?.openRound?.questions[0]?.id).toBe('B1');
  });

  it('turns an answer it cannot read into a plain reason', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ success: true, data: { run: { ...run, status: 'flying' }, session: null, can: {} } })));
    const r = await loadRun(run.id);
    expect(r).toMatchObject({ ok: false, code: 'bad_answer' });
  });

  it('sends answers and decisions to the run’s own address', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => json({ success: true, data: { decision: 'approved', revising: false } }, 202));
    vi.stubGlobal('fetch', fetchMock);
    await sendAnswers(run.id, [{ id: 'B1', selected: ['A'] }]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`/api/architecture/runs/${run.id}/answers`);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1].body))).toEqual({ answers: [{ id: 'B1', selected: ['A'] }] });
    expect(await decide(run.id, 'approved', '', 2)).toEqual({ ok: true, data: { decision: 'approved', revising: false } });
    expect(fetchMock.mock.calls[1]?.[0]).toBe(`/api/architecture/runs/${run.id}/decision`);
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1].body))).toEqual({ decision: 'approved', comment: '', docVersion: 2 });
  });
});
