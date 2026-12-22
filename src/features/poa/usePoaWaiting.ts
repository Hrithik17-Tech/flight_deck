import { useSyncExternalStore } from 'react';
import { useAuth } from '../../auth/useAuth';
import { poaWaiting, type PoaWaitingItem } from '../../integrations/poaApi';

/**
 * What POA waits on the signed-in person for, shared by the menu badge, Home, Approvals and the notifier: one read
 * when the first of them shows, then one a minute while the tab is visible. The server shares one read of POA
 * between everyone, so this costs POA nothing per person.
 */
export interface PoaWaitingState {
  /** null until the first read comes back. */
  items: PoaWaitingItem[] | null;
  problem: string;
  at: string;
}

const POLL_MS = 60_000;
const EMPTY: PoaWaitingState = { items: null, problem: '', at: '' };

let state = EMPTY;
let generation = 0;
let loading: Promise<void> | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

function publish(next: PoaWaitingState): void {
  state = next;
  for (const l of listeners) l();
}

/** Read again now; fresh asks the server to read POA again too (it does so at most every 20 s). */
export function refreshPoaWaiting(fresh = false): Promise<void> {
  if (useAuth.getState().status !== 'signedIn') return Promise.resolve();
  const mine = generation;
  loading ??= poaWaiting(fresh)
    .then((r) => {
      if (mine !== generation) return; // someone else signed in meanwhile
      publish(r.ok ? { items: r.data.items, problem: '', at: r.data.at } : { ...state, problem: r.message });
    })
    .finally(() => {
      loading = undefined;
    });
  return loading;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    void refreshPoaWaiting();
    timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void refreshPoaWaiting();
    }, POLL_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

const noSubscribe = () => () => undefined;

// A different person (or nobody) signed in: forget the last person's list.
useAuth.subscribe((s, prev) => {
  if (s.user?.id !== prev.user?.id) {
    generation += 1;
    publish(EMPTY);
    if (s.status === 'signedIn' && listeners.size > 0) void refreshPoaWaiting();
  }
});

export function usePoaWaiting(): PoaWaitingState {
  const signedIn = useAuth((s) => s.status === 'signedIn');
  const s = useSyncExternalStore(signedIn ? subscribe : noSubscribe, () => state, () => EMPTY);
  return signedIn ? s : EMPTY;
}

/** How many things wait on this person in POA's requests (0 until known). */
export function usePoaWaitingCount(): number {
  return usePoaWaiting().items?.length ?? 0;
}
