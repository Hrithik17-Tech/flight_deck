import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiCall, apiUrl, setApiToken, setUnauthorizedHandler } from '../integrations/api';
import { useStore } from '../store/useStore';
import { fetchMe, login, logout } from './authApi';
import { AUTH_KEY, useAuth } from './useAuth';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (data: unknown): Response => json({ success: true, data });
const fail = (status: number, code: string, message: string): Response => json({ success: false, error: { code, message } }, status);

const TOKEN = `fd_${'a'.repeat(43)}`;
const KABIR = { id: 3, username: 'kabir', displayName: 'Kabir Rao', role: 'developer', personaId: 'kabir', superAdmin: false };
const BOSS = { id: 12, username: 'superadmin', displayName: 'Super admin', role: 'super_admin', personaId: null, superAdmin: true };
const future = () => new Date(Date.now() + 3_600_000).toISOString();

afterEach(() => {
  vi.unstubAllGlobals();
  setApiToken(null);
});

describe('calling FlightDeck’s API', () => {
  it('uses the page’s own address when no API address was built in', () => {
    expect(apiUrl('/api/auth/me')).toBe('/api/auth/me');
  });

  it('sends JSON and the token, and unwraps the envelope', async () => {
    setApiToken(TOKEN);
    const fetchImpl = vi.fn(async () => ok({ n: 1 }));
    expect(await apiCall('/api/x', { method: 'POST', body: { a: 1 }, fetchImpl })).toEqual({ ok: true, data: { n: 1 } });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` });
  });

  it('sends no token when signed out, and no content type without a body', async () => {
    const fetchImpl = vi.fn(async () => ok(null));
    await apiCall('/api/x', { fetchImpl });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.headers).toEqual({});
  });

  it('tells the auth store when a signed-in call comes back 401', async () => {
    const ended = vi.fn();
    setUnauthorizedHandler(ended);
    setApiToken(TOKEN);
    expect(await apiCall('/api/x', { fetchImpl: async () => fail(401, 'unauthenticated', 'Sign in first.') })).toEqual({ ok: false, status: 401, code: 'unauthenticated', message: 'Sign in first.' });
    expect(ended).toHaveBeenCalledTimes(1);
    setApiToken(null);
    await apiCall('/api/x', { fetchImpl: async () => fail(401, 'unauthenticated', 'Sign in first.') });
    expect(ended).toHaveBeenCalledTimes(1);
    setUnauthorizedHandler(() => useAuth.getState().actions.expire());
  });

  it('words failures plainly and never throws', async () => {
    expect(await apiCall('/x', { fetchImpl: async () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }) })).toMatchObject({ ok: false, code: 'not_connected' });
    expect(await apiCall('/x', { fetchImpl: async () => new Response('{bad', { headers: { 'Content-Type': 'application/json' } }) })).toMatchObject({ ok: false, code: 'not_connected' });
    expect(await apiCall('/x', { fetchImpl: async () => json({}, 500) })).toMatchObject({ ok: false, status: 500, message: expect.stringMatching(/HTTP 500/) });
    expect(await apiCall('/x', { fetchImpl: async () => { throw new TypeError('down'); } })).toMatchObject({ ok: false, code: 'unreachable' });
    expect(await apiCall('/x', { fetchImpl: async () => { throw new DOMException('t', 'TimeoutError'); } })).toMatchObject({ ok: false, code: 'timeout', message: expect.stringMatching(/wake up/) });
  });
});

describe('the sign-in calls', () => {
  it('sends the username in lower case and checks the answer before trusting it', async () => {
    const fetchImpl = vi.fn(async () => ok({ token: TOKEN, expiresAt: future(), user: KABIR }));
    const r = await login(' Kabir ', 'pw-pw-pw-pw', fetchImpl);
    expect(r).toMatchObject({ ok: true, data: { token: TOKEN, user: KABIR } });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/auth/login');
    expect(JSON.parse(String(init.body))).toEqual({ username: 'kabir', password: 'pw-pw-pw-pw' });
    expect(await login('kabir', 'x', async () => ok({ token: 'not-a-token', expiresAt: future(), user: KABIR }))).toMatchObject({ ok: false, code: 'bad_answer' });
    expect(await login('kabir', 'x', async () => ok({ token: TOKEN, expiresAt: future(), user: { ...KABIR, superAdmin: 'yes' } }))).toMatchObject({ ok: false, code: 'bad_answer' });
  });

  it('reads who is signed in, and signs out without a body', async () => {
    expect(await fetchMe(async () => ok({ user: BOSS, expiresAt: future() }))).toMatchObject({ ok: true, data: { user: BOSS } });
    const fetchImpl = vi.fn(async () => ok(null));
    await logout(fetchImpl);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/auth/logout');
    expect(init.method).toBe('POST');
    expect(init.body).toBeUndefined();
  });
});

describe('the auth store', () => {
  beforeEach(() => {
    localStorage.clear();
    useStore.setState({ personaId: 'rohan', seatLock: null });
    useAuth.setState({ status: 'signedOut', user: null, error: null, busy: false });
  });

  it('signs a seat account in, keeps the token, and holds it in its own seat', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok({ token: TOKEN, expiresAt: future(), user: KABIR })));
    expect(await useAuth.getState().actions.signIn('kabir', 'pw-pw-pw-pw')).toBe(true);
    expect(useAuth.getState()).toMatchObject({ status: 'signedIn', user: KABIR, error: null, busy: false });
    expect(JSON.parse(localStorage.getItem(AUTH_KEY) ?? '{}').token).toBe(TOKEN);
    expect(useStore.getState()).toMatchObject({ personaId: 'kabir', seatLock: 'kabir' });
    useStore.getState().actions.setPersona('sam');
    expect(useStore.getState().personaId).toBe('kabir');
  });

  it('lets the super admin sit in any seat', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok({ token: TOKEN, expiresAt: future(), user: BOSS })));
    await useAuth.getState().actions.signIn('superadmin', 'pw-pw-pw-pw');
    expect(useStore.getState().seatLock).toBeNull();
    useStore.getState().actions.setPersona('sam');
    expect(useStore.getState().personaId).toBe('sam');
  });

  it('shows the server’s reason when sign-in fails, and stores nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => fail(401, 'wrong_credentials', 'Wrong username or password.')));
    expect(await useAuth.getState().actions.signIn('kabir', 'nope')).toBe(false);
    expect(useAuth.getState()).toMatchObject({ status: 'signedOut', error: 'Wrong username or password.', busy: false });
    expect(localStorage.getItem(AUTH_KEY)).toBeNull();
  });

  it('restores a saved sign-in, and drops it when the server says it ended', async () => {
    localStorage.setItem(AUTH_KEY, JSON.stringify({ token: TOKEN, expiresAt: future() }));
    vi.stubGlobal('fetch', vi.fn(async () => ok({ user: KABIR, expiresAt: future() })));
    await useAuth.getState().actions.restore();
    expect(useAuth.getState()).toMatchObject({ status: 'signedIn', user: KABIR });

    vi.stubGlobal('fetch', vi.fn(async () => fail(401, 'unauthenticated', 'Your sign-in has ended. Sign in again.')));
    await useAuth.getState().actions.restore();
    expect(useAuth.getState()).toMatchObject({ status: 'signedOut', user: null, error: 'Your sign-in has ended. Sign in again.' });
    expect(localStorage.getItem(AUTH_KEY)).toBeNull();
    expect(useStore.getState().seatLock).toBeNull();
  });

  it('keeps a saved sign-in when the server is only asleep or unreachable', async () => {
    localStorage.setItem(AUTH_KEY, JSON.stringify({ token: TOKEN, expiresAt: future() }));
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('down'); }));
    await useAuth.getState().actions.restore();
    expect(useAuth.getState()).toMatchObject({ status: 'signedOut', error: expect.stringMatching(/could not be reached/) });
    expect(localStorage.getItem(AUTH_KEY)).not.toBeNull();
  });

  it('ignores an expired saved sign-in without asking the server', async () => {
    localStorage.setItem(AUTH_KEY, JSON.stringify({ token: TOKEN, expiresAt: new Date(Date.now() - 1_000).toISOString() }));
    const fetchStub = vi.fn();
    vi.stubGlobal('fetch', fetchStub);
    useAuth.setState({ status: 'checking' });
    await useAuth.getState().actions.restore();
    expect(fetchStub).not.toHaveBeenCalled();
    expect(useAuth.getState().status).toBe('signedOut');
  });

  it('signs out: tells the server, forgets the token and frees the seat', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok({ token: TOKEN, expiresAt: future(), user: KABIR })));
    await useAuth.getState().actions.signIn('kabir', 'pw-pw-pw-pw');
    const fetchStub = vi.fn(async () => ok(null));
    vi.stubGlobal('fetch', fetchStub);
    await useAuth.getState().actions.signOut();
    expect(fetchStub).toHaveBeenCalledWith('/api/auth/logout', expect.objectContaining({ method: 'POST' }));
    expect(useAuth.getState()).toMatchObject({ status: 'signedOut', user: null, error: null });
    expect(localStorage.getItem(AUTH_KEY)).toBeNull();
    expect(useStore.getState().seatLock).toBeNull();
  });

  it('shows the sign-in page again when a later call finds the sign-in ended', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok({ token: TOKEN, expiresAt: future(), user: KABIR })));
    await useAuth.getState().actions.signIn('kabir', 'pw-pw-pw-pw');
    await apiCall('/api/radar/agents', { fetchImpl: async () => fail(401, 'unauthenticated', 'Your sign-in has ended. Sign in again.') });
    expect(useAuth.getState()).toMatchObject({ status: 'signedOut', error: 'Your sign-in has ended. Sign in again.' });
  });
});
