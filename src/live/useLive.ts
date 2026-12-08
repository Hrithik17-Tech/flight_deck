import { useEffect } from 'react';
import { create } from 'zustand';
import { poa, PoaError } from './client';
import type { PoaAsk, PoaFlow, PoaIncident, PoaRun, PoaSummary } from './types';

/**
 * Live data from POA, kept apart from the demo simulation: the demo's clock and agents never touch it.
 * Read-only for now; every change still happens in POA.
 */

export type LiveStatus = 'idle' | 'loading' | 'ready' | 'signed-out' | 'unreachable';

interface LiveState {
  status: LiveStatus;
  user: string;
  error: string;
  summary: PoaSummary | null;
  runs: PoaRun[];
  asks: PoaAsk[];
  incidents: PoaIncident[];
  flows: Record<string, PoaFlow>;
  updatedAt: number;
  refresh: () => Promise<void>;
  loadFlow: (rid: string) => Promise<void>;
  signIn: (token: string) => Promise<boolean>;
  signOut: () => Promise<void>;
}

function failed(e: unknown): Pick<LiveState, 'status' | 'error'> {
  if (e instanceof PoaError && e.status === 401) return { status: 'signed-out', error: '' };
  return { status: 'unreachable', error: e instanceof Error ? e.message : String(e) };
}

export const useLive = create<LiveState>((set, get) => ({
  status: 'idle',
  user: '',
  error: '',
  summary: null,
  runs: [],
  asks: [],
  incidents: [],
  flows: {},
  updatedAt: 0,

  async refresh() {
    if (get().status === 'idle') set({ status: 'loading' });
    try {
      const me = await poa.me();
      if (me.auth && !me.user) {
        set({ status: 'signed-out', user: '' });
        return;
      }
      const [summary, runs, asks, incidents] = await Promise.all([poa.summary(), poa.runs(), poa.asks(), poa.incidents()]);
      set({ status: 'ready', user: me.user ?? '', error: '', summary, runs, asks, incidents, updatedAt: Date.now() });
    } catch (e) {
      set(failed(e));
    }
  },

  async loadFlow(rid) {
    try {
      const flow = await poa.flow(rid);
      set((s) => ({ flows: { ...s.flows, [rid]: flow } }));
    } catch (e) {
      if (e instanceof PoaError && e.status === 401) set({ status: 'signed-out' });
    }
  },

  async signIn(token) {
    try {
      await poa.login(token);
    } catch (e) {
      set({ error: e instanceof PoaError && e.status === 401 ? 'That sign-in code is not right.' : failed(e).error });
      return false;
    }
    set({ error: '' });
    await get().refresh();
    return true;
  },

  async signOut() {
    try {
      await poa.logout();
    } finally {
      set({ status: 'signed-out', user: '', summary: null, runs: [], asks: [], incidents: [], flows: {} });
    }
  },
}));

/** Refresh while a Live screen is open (every 15 s), and load one request's detail when given. */
export function useLivePolling(rid?: string): void {
  const refresh = useLive((s) => s.refresh);
  const loadFlow = useLive((s) => s.loadFlow);
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      if (stop) return;
      await refresh();
      if (rid && useLive.getState().status === 'ready') await loadFlow(rid);
    };
    void tick();
    const id = window.setInterval(tick, 15_000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, [refresh, loadFlow, rid]);
}
