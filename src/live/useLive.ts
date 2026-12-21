import { useCallback, useEffect, useState } from 'react';
import { create } from 'zustand';
import { apiToken } from '../integrations/api';
import { useStore } from '../store/useStore';
import { poa, PoaError } from './client';
import type { PoaAsk, PoaDesignTask, PoaFlow, PoaIncident, PoaMe, PoaRun, PoaRunDetail, PoaSummary } from './types';

/**
 * Live data from POA, kept apart from the demo simulation: the demo's clock and agents never touch it.
 * Decisions made here are sent to POA (see client.ts); the screens then show what POA says, never a local guess.
 */

export type LiveStatus = 'idle' | 'loading' | 'ready' | 'signed-out' | 'unreachable';

interface LiveState {
  status: LiveStatus;
  user: string;
  me: PoaMe | null;
  error: string;
  summary: PoaSummary | null;
  runs: PoaRun[];
  asks: PoaAsk[];
  incidents: PoaIncident[];
  flows: Record<string, PoaFlow>;
  details: Record<string, PoaRunDetail>;
  designs: Record<string, PoaDesignTask[]>;
  updatedAt: number;
  refresh: () => Promise<void>;
  loadFlow: (rid: string) => Promise<void>;
  loadDetail: (rid: string) => Promise<void>;
  loadDesigns: (rid: string) => Promise<void>;
  signIn: (token: string) => Promise<boolean>;
  /** Ask POA again to accept the FlightDeck sign-in (after it failed). */
  retryFlightDeck: () => Promise<void>;
  signOut: () => Promise<void>;
}

/** The FlightDeck session POA was last asked to accept: asked once per session, so a refusal or a sign-out from POA
 * does not loop. */
let fdTried: string | null = null;

/** Signed in to FlightDeck and POA accepts that: sign in to POA with it, no code. Returns whether it worked. */
async function viaFlightDeck(me: PoaMe): Promise<boolean> {
  const token = apiToken();
  if (!me.flightdeck_login || !token || fdTried === token) return false;
  fdTried = token;
  try {
    await poa.loginFlightDeck(token);
    return true;
  } catch (e) {
    useLive.setState({ error: e instanceof Error ? `Signing in through FlightDeck did not work: ${e.message}` : '' });
    return false;
  }
}

function failed(e: unknown): Pick<LiveState, 'status' | 'error'> {
  if (e instanceof PoaError && e.status === 401) return { status: 'signed-out', error: '' };
  return { status: 'unreachable', error: e instanceof Error ? e.message : String(e) };
}

export const useLive = create<LiveState>((set, get) => ({
  status: 'idle',
  user: '',
  me: null,
  error: '',
  summary: null,
  runs: [],
  asks: [],
  incidents: [],
  flows: {},
  details: {},
  designs: {},
  updatedAt: 0,

  async refresh() {
    if (get().status === 'idle') set({ status: 'loading' });
    try {
      let me = await poa.me();
      if (me.auth && !me.user && (await viaFlightDeck(me))) me = await poa.me();
      if (me.auth && !me.user) {
        set({ status: 'signed-out', user: '', me });
        return;
      }
      const [summary, runs, asks, incidents] = await Promise.all([poa.summary(), poa.runs(), poa.asks(), poa.incidents()]);
      set({ status: 'ready', user: me.user ?? '', me, error: '', summary, runs, asks, incidents, updatedAt: Date.now() });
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

  async loadDetail(rid) {
    try {
      const detail = await poa.detail(rid);
      set((s) => ({ details: { ...s.details, [rid]: detail } }));
      // design review: only requests that have UI design tasks
      if (detail.tasks.some((t) => t.contract?.type === 'UI_DESIGN')) await get().loadDesigns(rid);
    } catch (e) {
      if (e instanceof PoaError && e.status === 401) set({ status: 'signed-out' });
    }
  },

  async loadDesigns(rid) {
    try {
      const designs = await poa.designs(rid);
      set((s) => ({ designs: { ...s.designs, [rid]: designs } }));
    } catch {
      /* the design review is optional */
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

  async retryFlightDeck() {
    fdTried = null;
    set({ error: '' });
    await get().refresh();
  },

  async signOut() {
    try {
      await poa.logout();
    } finally {
      set({ status: 'signed-out', user: '', summary: null, runs: [], asks: [], incidents: [], flows: {}, details: {}, designs: {} });
    }
  },
}));

/** Everything the screens show about one request: the list, its team flow and its full record. */
async function reload(rid?: string): Promise<void> {
  const s = useLive.getState();
  await s.refresh();
  if (rid && useLive.getState().status === 'ready') await Promise.all([s.loadFlow(rid), s.loadDetail(rid)]);
}

/** Refresh while a Live screen is open (every 15 s), and load one request's detail when given. */
export function useLivePolling(rid?: string): void {
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      if (stop || document.hidden) return;
      await reload(rid);
    };
    void tick();
    const id = window.setInterval(tick, 15_000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, [rid]);
}

/**
 * Send one decision to POA. Shows FlightDeck's toast either way and reads POA again on success, so the screen shows
 * what POA now says. Returns whether POA accepted it.
 */
export function useLiveAction(rid?: string) {
  const toast = useStore((s) => s.actions.toast);
  const [busy, setBusy] = useState(false);
  const act = useCallback(
    async (work: () => Promise<unknown>, done: string, body?: string): Promise<boolean> => {
      setBusy(true);
      try {
        await work();
        toast({ tone: 'good', title: done, body });
        await reload(rid);
        return true;
      } catch (e) {
        if (e instanceof PoaError && e.status === 401) useLive.setState({ status: 'signed-out' });
        toast({ tone: 'bad', title: 'POA did not accept it', body: e instanceof Error ? e.message : String(e) });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [toast, rid],
  );
  return { act, busy };
}

/** POA's own stages (analysis, planning): stepped one after another until POA waits for someone. */
const STAGES = new Set(['INTAKE_DONE', 'REQUIREMENTS_ACCEPTED', 'SCOPE_CONFIRMED', 'PROJECT_CONFIRMED', 'MEMORY_CHECKED', 'GAP_ANALYSED',
  'PLAN_APPROVED']);
/** Work that waits on agents: execution, and the team pipeline's messages. One step every 15 s is enough. */
const SLOW = new Set(['CONTRACTS_ISSUED', 'EXECUTING', 'AWAITING_MEMORY', 'HANDED_OFF']);

/** What the driver does for a status: run the stages now, nudge every 15 s, or nothing (a person decides, or done). */
export function driveMode(status: string | undefined, error?: string, waitingFor?: string): 'stages' | 'slow' | 'none' {
  if (!status || error || waitingFor) return 'none';
  return STAGES.has(status) ? 'stages' : SLOW.has(status) ? 'slow' : 'none';
}

/**
 * The hosted POA (Vercel) runs a request only while someone asks it to: POA's own page calls /step while it is open.
 * This does the same while a Live request page is open, so a request keeps moving when it is watched from FlightDeck.
 * Stops on an error (that waits for a person to press Retry) and when POA waits for a person.
 */
export function useServerlessDriver(rid: string, status: string | undefined, error: string | undefined, waitingFor: string | undefined): boolean {
  const serverless = useLive((s) => s.me?.mode === 'serverless');
  const [driving, setDriving] = useState(false);
  const [round, setRound] = useState(0);
  const mode = serverless ? driveMode(status, error, waitingFor) : 'none';
  useEffect(() => {
    if (mode === 'none') return undefined;
    let stop = false;
    let again: number | undefined;
    (async () => {
      setDriving(mode === 'stages');
      try {
        for (let i = 0; i < (mode === 'stages' ? 12 : 1) && !stop; i++) {
          const r = await poa.step(rid);
          if (r.busy) {
            await new Promise((ok) => setTimeout(ok, 4000));
            continue;
          }
          await reload(rid);
          if (!r.more) break;
        }
      } catch {
        /* the next poll shows POA's error, with Retry */
      } finally {
        if (!stop) {
          setDriving(false);
          again = window.setTimeout(() => setRound((n) => n + 1), mode === 'stages' ? 1500 : 15_000);
        }
      }
    })();
    return () => {
      stop = true;
      window.clearTimeout(again);
      setDriving(false);
    };
  }, [mode, rid, round]);
  return driving;
}
