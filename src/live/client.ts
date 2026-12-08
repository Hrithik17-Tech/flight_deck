import type { PoaAgent, PoaAsk, PoaFlow, PoaIncident, PoaMe, PoaRun, PoaSummary } from './types';

/**
 * Talks to POA over its HTTP API, read-only. FlightDeck is meant to be served by POA itself (same origin), so the
 * login is POA's own session cookie and no token ever sits in the browser's code. In development the Vite server
 * forwards /api to POA (see vite.config.ts).
 */

const BASE = (import.meta.env.VITE_POA_URL as string | undefined)?.replace(/\/$/, '') ?? '';

export class PoaError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** A double-clicked single-file build has no server to ask. */
export function liveAvailable(): boolean {
  return BASE !== '' || (typeof location !== 'undefined' && location.protocol !== 'file:');
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let r: Response;
  try {
    r = await fetch(BASE + path, {
      credentials: BASE ? 'include' : 'same-origin',
      headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
      ...init,
    });
  } catch {
    throw new PoaError('POA cannot be reached', 0);
  }
  if (!r.ok) {
    let detail = r.statusText;
    try {
      detail = ((await r.json()) as { detail?: string }).detail ?? detail;
    } catch {
      /* not JSON */
    }
    throw new PoaError(detail || `HTTP ${r.status}`, r.status);
  }
  return (await r.json()) as T;
}

export const poa = {
  me: () => call<PoaMe>('/api/me'),
  login: (token: string) => call<{ user: string }>('/api/login', { method: 'POST', body: JSON.stringify({ token }) }),
  logout: () => call<unknown>('/api/logout', { method: 'POST' }),
  summary: () => call<PoaSummary>('/api/flow/summary'),
  runs: () => call<PoaRun[]>('/api/runs'),
  agents: () => call<PoaAgent[]>('/api/flow/agents'),
  asks: () => call<PoaAsk[]>('/api/flow/asks'),
  incidents: () => call<PoaIncident[]>('/api/flow/incidents?status=open'),
  flow: (rid: string) => call<PoaFlow>(`/api/runs/${encodeURIComponent(rid)}/flow`),
};
