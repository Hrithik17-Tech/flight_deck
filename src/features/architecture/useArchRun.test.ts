import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retryDelay } from '../../domain/architecture';
import { useStore } from '../../store/useStore';
import { useArchRun } from './useArchRun';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fail = (status: number, code: string, message: string) => json({ success: false, error: { code, message } }, status);

const run = (status: string, docVersion = 0) => ({
  id: 'arch-0a1b2c3d4e', title: 'Exam booking', requestRef: 'TDRF-1065', status, docVersion, decision: null,
  startedBy: { id: 3, name: 'Kabir Rao' }, createdAt: '2026-12-20T10:00:00.000Z', updatedAt: '2026-12-20T10:01:00.000Z',
});
const doc = (version: number) => ({ filename: 'a.md', markdown: '# A', version, keyDecisions: [], openQuestions: [] });
const view = (status: string, version = 0) => ({
  success: true,
  data: {
    run: run(status, version),
    session: { status: status === 'completed' ? 'completed' : 'in_progress', waitingForAnswers: false, events: [], ...(version ? { document: doc(version) } : {}) },
    can: { answer: false, revise: false, retry: false, decide: status === 'completed' },
  },
});

/** Lets the stubbed fetch and the hook's state updates settle. */
const flush = () => act(async () => {
  await vi.advanceTimersByTimeAsync(0);
});

beforeEach(() => {
  vi.useFakeTimers();
  useStore.setState({ toasts: [] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('one design run on the page', () => {
  it('keeps looking after a server error, more slowly, while the agent works', async () => {
    const replies = [json(view('working')), fail(502, 'architecture_agent_failed', 'Bad gateway'), fail(503, 'unavailable', 'Waking up'), json(view('completed', 1))];
    const fetchMock = vi.fn(async () => replies.shift() ?? json(view('completed', 1)));
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useArchRun('arch-0a1b2c3d4e'));
    await flush();
    expect(result.current.load).toMatchObject({ status: 'ready', view: { run: { status: 'working' } } });

    await act(async () => vi.advanceTimersByTimeAsync(4_000)); // the next look: a 502
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.load).toMatchObject({ status: 'ready' }); // the last good view stays

    await act(async () => vi.advanceTimersByTimeAsync(retryDelay(1) - 1));
    expect(fetchMock).toHaveBeenCalledTimes(2); // backing off, not giving up
    await act(async () => vi.advanceTimersByTimeAsync(1)); // a 503
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await act(async () => vi.advanceTimersByTimeAsync(retryDelay(2))); // back, with the document
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(result.current.load).toMatchObject({ status: 'ready', view: { run: { status: 'completed' } } });

    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(fetchMock).toHaveBeenCalledTimes(4); // the agent is back: no more polling
  });

  it('stops on a run that does not exist', async () => {
    const fetchMock = vi.fn(async () => fail(404, 'not_found', 'No such design run.'));
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useArchRun('arch-0a1b2c3d4e'));
    await flush();
    expect(result.current.load).toEqual({ status: 'failed', reason: 'No such design run.' });
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends the version on screen, and says so when a newer one exists', async () => {
    const calls: { url: string; body?: unknown }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith('/decision')) return fail(409, 'newer_version', 'The agent has written version 2 since you opened version 1.');
      return json(view('completed', calls.length > 1 ? 2 : 1));
    }));
    const { result } = renderHook(() => useArchRun('arch-0a1b2c3d4e'));
    await flush();

    let saved = true;
    await act(async () => {
      saved = await result.current.decide('approved', '', 1);
    });
    await flush();
    expect(saved).toBe(false);
    expect(calls[1]).toEqual({ url: '/api/architecture/runs/arch-0a1b2c3d4e/decision', body: { decision: 'approved', comment: '', docVersion: 1 } });
    expect(useStore.getState().toasts.slice(-1)[0]).toMatchObject({ tone: 'warn', title: 'A newer version of this design exists' });
    // The page looks again at once, so the lead sees version 2.
    expect(result.current.load).toMatchObject({ status: 'ready', view: { session: { document: { version: 2 } } } });
  });
});
