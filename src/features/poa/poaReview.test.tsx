import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadPoaRequest, mayStillHappen, type PoaView } from '../../integrations/poaApi';
import { useStore } from '../../store/useStore';
import { ArchitecturePage } from '../architecture/ArchitecturePage';
import { PoaRequestPage } from './PoaRequestPage';

/** Each reply as FlightDeck's server sends it ({success, data}), in order; the last one repeats. */
function serverSays(...replies: { data?: unknown; status?: number; error?: unknown }[]) {
  let i = 0;
  const fn = vi.fn(async (_url: string, _init?: RequestInit) => {
    const r = replies[Math.min(i++, replies.length - 1)]!;
    const status = r.status ?? 200;
    return new Response(JSON.stringify(status < 400 ? { success: true, data: r.data } : { success: false, error: r.error }), { status, headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const request = { requestId: 'RUN-AB12CD', title: '[FlightDeck test] OMS', askedBy: 1, askedByName: 'Asha', status: 'HANDED_OFF', stage: '', summary: '', needsPeople: false, createdAt: '2026-12-22T05:00:00Z', seenAt: '2026-12-22T05:00:00Z' };
const view = (over: Partial<PoaView> = {}): PoaView => ({
  request, status: 'HANDED_OFF', stage: 'With the team', summary: 'Agents at work', error: '', liveUrl: '', costUsd: 0.1, problems: [], agents: [],
  scope: {}, questions: [], trimmed: '', can: { cancel: true }, fetchedAt: '2026-12-22T05:00:00Z', history: [], ...over,
});

const openPage = () => render(
  <MemoryRouter initialEntries={['/requests/RUN-AB12CD']}>
    <Routes><Route path="/requests/:id" element={<PoaRequestPage />} /></Routes>
  </MemoryRouter>,
);

describe('POA’s replies are checked before the page uses them', () => {
  it('refuses a reply of the wrong shape, and drops a live address that is not https://', async () => {
    serverSays({ data: { view: { request, status: 3 } } });
    expect(await loadPoaRequest('RUN-AB12CD')).toMatchObject({ ok: false, code: 'bad_answer' });
    serverSays({ data: { view: view({ liveUrl: 'javascript:alert(document.cookie)' }) } });
    const r = await loadPoaRequest('RUN-AB12CD');
    expect(r.ok && r.data.view.liveUrl).toBe('');
    serverSays({ data: { view: view({ liveUrl: 'https://oms.vercel.app' }) } });
    const ok = await loadPoaRequest('RUN-AB12CD');
    expect(ok.ok && ok.data.view.liveUrl).toBe('https://oms.vercel.app');
  });

  it('knows a write that ran out of time may still have reached POA', () => {
    expect(mayStillHappen({ code: 'timeout', status: 0 })).toBe(true);
    expect(mayStillHappen({ code: 'poa_slow', status: 504 })).toBe(true);
    expect(mayStillHappen({ code: 'openwebui_failed', status: 502, message: 'POA’s agent in Open WebUI took too long. The request may still have moved on: reload in a minute.' })).toBe(true);
    expect(mayStillHappen({ code: 'poa_refused', status: 409, message: 'That question is no longer open' })).toBe(false);
  });
});

describe('the request page', () => {
  it('shows the live link only for an https:// address', async () => {
    serverSays({ data: { view: view({ status: 'DEPLOYED', liveUrl: 'https://oms.vercel.app' }) } });
    openPage();
    expect(await screen.findByRole('link', { name: /It’s live/ })).toHaveAttribute('href', 'https://oms.vercel.app');
  });

  it('stops asking POA once the request is finished (each look can be a paid model call)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const f = serverSays({ data: { view: view({ status: 'CANCELLED', can: { cancel: false } }) } });
    openPage();
    await screen.findByText('[FlightDeck test] OMS');
    const reads = () => f.mock.calls.filter((c) => String(c[0]).startsWith('/api/poa/requests/RUN-AB12CD')).length;
    expect(reads()).toBe(1);
    await act(async () => {
      vi.advanceTimersByTime(5 * 60_000);
    });
    expect(reads()).toBe(1);
  });

  it('keeps reading an open request once a minute', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const f = serverSays({ data: { view: view() } });
    openPage();
    await screen.findByText('[FlightDeck test] OMS');
    await act(async () => {
      vi.advanceTimersByTime(2 * 60_000 + 100);
    });
    expect(f.mock.calls.filter((c) => String(c[0]).startsWith('/api/poa/requests/RUN-AB12CD')).length).toBeGreaterThanOrEqual(3);
  });

  it('says “still checking” when a write runs out of time, never that POA did not take it', async () => {
    const plan = { id: 'Q-plan-v1', source: 'gate' as const, kind: 'plan_approval', prompt: 'Approve the plan', options: [{ id: 'approve', label: 'approve', detail: '', suggested: false }],
      multi: false, allowText: true, context: {}, who: 'A product owner or a tech lead (H2)', canAnswer: true, people: [] };
    serverSays(
      { data: { view: view({ status: 'AWAITING_PLAN_APPROVAL', questions: [plan] }) } },
      { status: 504, error: { code: 'poa_slow', message: 'POA is slow' } },
      { data: { view: view({ status: 'AWAITING_PLAN_APPROVAL', questions: [plan] }) } },
    );
    useStore.setState({ toasts: [] });
    openPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await vi.waitFor(() => expect(useStore.getState().toasts.length).toBeGreaterThan(0));
    const titles = useStore.getState().toasts.map((t) => t.title);
    expect(titles).toContain('Still checking, reload in a minute');
    expect(titles).not.toContain('POA did not take that');
  });
});

describe('the Architecture screen when its agent is not set up', () => {
  it('keeps Raj’s setup message and adds the way through POA below it', async () => {
    serverSays({ data: { configured: false, runs: [], startsLeftToday: 20, canDecide: false } });
    render(<MemoryRouter initialEntries={['/architecture']}><ArchitecturePage /></MemoryRouter>);
    expect(await screen.findByTestId('arch-not-configured')).toHaveTextContent('FlightDeck’s server needs ARCH_AGENT_URL and ARCH_AGENT_KEY');
    expect(screen.getByText('The Architecture Agent is not connected yet')).toBeInTheDocument();
    expect(screen.getByText(/reach the Architecture Agent through FlightDeck/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open Requests/ })).toHaveAttribute('href', '/requests');
  });
});
