import { afterEach, describe, expect, it, vi } from 'vitest';
import { setApiToken } from '../integrations/api';
import { useLive } from './useLive';

/** A fake POA: /api/me says signed out until /api/login/flightdeck accepted the FlightDeck session. */
function fakePoa(accept: boolean, flightdeckLogin = true) {
  let user: string | null = null;
  const calls: { url: string; body?: unknown }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.endsWith('/api/me')) return json(200, { auth: true, user, mode: 'serverless', flightdeck_login: flightdeckLogin });
    if (url.endsWith('/api/login/flightdeck')) {
      if (!accept) return json(401, { detail: 'FlightDeck says this sign-in has ended' });
      user = 'priya';
      return json(200, { user });
    }
    if (url.endsWith('/api/flow/summary')) return json(200, {});
    return json(200, []);
  }));
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  setApiToken(null);
  useLive.setState({ status: 'idle', user: '', me: null, error: '' });
});

describe('signed in to FlightDeck means signed in to POA', () => {
  it('Live signs in to POA with the FlightDeck session, no code asked', async () => {
    setApiToken('fd_session-1');
    const calls = fakePoa(true);
    await useLive.getState().refresh();
    expect(useLive.getState().status).toBe('ready');
    expect(useLive.getState().user).toBe('priya');
    expect(calls.find((c) => c.url.endsWith('/api/login/flightdeck'))?.body).toEqual({ token: 'fd_session-1' });
  });

  it('a refusal shows the reason, and is not asked again for the same session', async () => {
    setApiToken('fd_session-2');
    const calls = fakePoa(false);
    await useLive.getState().refresh();
    expect(useLive.getState().status).toBe('signed-out');
    expect(useLive.getState().error).toContain('Signing in through FlightDeck did not work');
    await useLive.getState().refresh();
    expect(calls.filter((c) => c.url.endsWith('/api/login/flightdeck'))).toHaveLength(1);
  });

  it('“Try again” asks POA once more with the same FlightDeck session', async () => {
    setApiToken('fd_session-4');
    const calls = fakePoa(false);
    await useLive.getState().refresh();
    await useLive.getState().retryFlightDeck();
    expect(calls.filter((c) => c.url.endsWith('/api/login/flightdeck'))).toHaveLength(2);
  });

  it('a POA without FlightDeck sign-in never asks for a code: it says what is missing', async () => {
    setApiToken('fd_session-3');
    const calls = fakePoa(true, false);
    await useLive.getState().refresh();
    expect(useLive.getState().status).toBe('signed-out');
    expect(calls.some((c) => c.url.endsWith('/api/login/flightdeck'))).toBe(false);
  });
});
