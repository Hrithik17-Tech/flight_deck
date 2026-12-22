import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const API = 'https://api.example.test';
const HEALTH = `${API}/healthz`;
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (data: unknown): Response => json({ success: true, data });
/** What the browser reports when Render's own error page (no CORS header) answers. */
const blocked = (): never => { throw new TypeError('Failed to fetch'); };

/** A fresh copy of the API client, built for an API on another address (or this page's own when base is ''). */
async function client(base = API) {
  vi.resetModules();
  vi.stubEnv('VITE_API_BASE_URL', base);
  return import('./api');
}

const urlsOf = (f: { mock: { calls: unknown[][] } }) => f.mock.calls.map((c) => c[0]);

describe('waking FlightDeck’s server', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('asks the health page first, with no token, so the browser needs no permission check', async () => {
    const { apiCall, setApiToken } = await client();
    setApiToken('secret-token');
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => ok(1));
    expect(await apiCall('/api/x', { fetchImpl })).toEqual({ ok: true, data: 1 });
    expect(urlsOf(fetchImpl)).toEqual([HEALTH, `${API}/api/x`]);
    expect(fetchImpl.mock.calls[0][1]?.headers).toBeUndefined();
  });

  it('keeps trying while the server wakes, then makes the call', async () => {
    const { apiCall } = await client();
    let tries = 0;
    const fetchImpl = vi.fn(async (url: string) => (url === HEALTH && ++tries < 3 ? blocked() : ok('up')));
    const r = apiCall('/api/x', { fetchImpl });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await r).toEqual({ ok: true, data: 'up' });
    expect(urlsOf(fetchImpl)).toEqual([HEALTH, HEALTH, HEALTH, `${API}/api/x`]);
  });

  it('wakes once for calls made together, and again only after a quiet spell', async () => {
    const { apiCall } = await client();
    const fetchImpl = vi.fn(async (_url: string) => ok(1));
    const wakes = () => urlsOf(fetchImpl).filter((u) => u === HEALTH).length;
    await Promise.all([apiCall('/api/a', { fetchImpl }), apiCall('/api/b', { fetchImpl })]);
    await apiCall('/api/c', { fetchImpl });
    expect(wakes()).toBe(1);
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    await apiCall('/api/d', { fetchImpl });
    expect(wakes()).toBe(2);
  });

  it('retries a read that was cut off, but never sends a change twice', async () => {
    const { apiCall } = await client();
    let cut = true;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url !== HEALTH && cut) { cut = false; return blocked(); }
      return ok('done');
    });
    expect(await apiCall('/api/read', { fetchImpl })).toEqual({ ok: true, data: 'done' });
    expect(urlsOf(fetchImpl)).toEqual([HEALTH, `${API}/api/read`, HEALTH, `${API}/api/read`]);

    cut = true;
    fetchImpl.mockClear();
    expect(await apiCall('/api/change', { method: 'POST', body: {}, fetchImpl })).toMatchObject({ ok: false, code: 'unreachable' });
    expect(urlsOf(fetchImpl)).toEqual([`${API}/api/change`]);
    // The next press checks the server is up first.
    expect(await apiCall('/api/change', { method: 'POST', body: {}, fetchImpl })).toMatchObject({ ok: true });
    expect(urlsOf(fetchImpl)).toEqual([`${API}/api/change`, HEALTH, `${API}/api/change`]);
  });

  it('gives up within the call’s own time limit and says the server may be waking', async () => {
    const { apiCall } = await client();
    const fetchImpl = vi.fn(async (_url: string) => blocked());
    const r = apiCall('/api/auth/logout', { method: 'POST', timeoutMs: 10_000, fetchImpl });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await r).toMatchObject({ ok: false, code: 'timeout', message: expect.stringMatching(/wake up/) });
    expect(urlsOf(fetchImpl)).not.toContain(`${API}/api/auth/logout`);
  });

  it('does not wait when this device is offline', async () => {
    const { apiCall } = await client();
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    const fetchImpl = vi.fn(async (_url: string) => ok(1));
    expect(await apiCall('/api/x', { fetchImpl })).toMatchObject({ ok: false, code: 'unreachable' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not wait when something other than the API answers: the call itself says so', async () => {
    const { apiCall } = await client();
    const fetchImpl = vi.fn(async (_url: string) => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }));
    expect(await apiCall('/api/x', { fetchImpl })).toMatchObject({ ok: false, code: 'not_connected' });
    expect(urlsOf(fetchImpl)).toEqual([HEALTH, `${API}/api/x`]);
  });

  it('sends a read at most twice', async () => {
    const { apiCall } = await client();
    const fetchImpl = vi.fn(async (url: string) => (url === HEALTH ? ok(1) : blocked()));
    expect(await apiCall('/api/x', { fetchImpl })).toMatchObject({ ok: false, code: 'unreachable' });
    expect(urlsOf(fetchImpl).filter((u) => u !== HEALTH)).toHaveLength(2);
  });

  it('tries to wake it again on the next call after giving up', async () => {
    const { apiCall } = await client();
    let down = true;
    const fetchImpl = vi.fn(async (_url: string) => (down ? blocked() : ok(1)));
    const first = apiCall('/api/x', { fetchImpl });
    await vi.advanceTimersByTimeAsync(80_000);
    expect(await first).toMatchObject({ ok: false, code: 'timeout', message: expect.stringMatching(/super admin/) });
    down = false;
    expect(await apiCall('/api/x', { fetchImpl })).toEqual({ ok: true, data: 1 });
  });

  it('sends nothing when the page closed while the server was waking', async () => {
    const { apiCall } = await client();
    let down = true;
    const page = new AbortController();
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === HEALTH && down) return blocked();
      init?.signal?.throwIfAborted();
      return ok(1);
    });
    const r = apiCall('/api/x', { method: 'POST', body: {}, signal: page.signal, fetchImpl });
    page.abort();
    down = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await r).toMatchObject({ ok: false });
    expect(urlsOf(fetchImpl)).not.toContain(`${API}/api/x`);
  });

  it('does nothing extra when the API shares the page’s address', async () => {
    const { apiCall } = await client('');
    const fetchImpl = vi.fn(async (_url: string) => ok(1));
    await apiCall('/api/x', { fetchImpl });
    expect(urlsOf(fetchImpl)).toEqual(['/api/x']);
  });
});
