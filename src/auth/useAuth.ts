import { create } from 'zustand';
import { personaById } from '../data/people';
import { setApiToken, setUnauthorizedHandler, wakeApi } from '../integrations/api';
import { readJson, removeKey, writeJson } from '../store/persist';
import { useStore } from '../store/useStore';
import { fetchMe, login, logout, type AuthUser, type ScreenRules } from './authApi';

/**
 * Who is signed in. The token sits in localStorage until it expires or the person signs out; the
 * server checks it on every call. A normal account sits in its own seat only; the super admin may
 * sit in any seat and opens every screen, the Opportunity Radar included.
 */

export const AUTH_KEY = 'flightdeck:auth';

export type AuthStatus = 'checking' | 'signedOut' | 'signedIn';

interface Saved {
  token: string;
  expiresAt: string;
}

export interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  /** The super admin's screen rules for this person (empty for the super admin). */
  screens: ScreenRules;
  /** Why the last sign-in or check failed, in plain words. */
  error: string | null;
  busy: boolean;
  actions: {
    /** Checks a saved token with the server. Called once when the app opens. */
    restore: () => Promise<void>;
    signIn: (username: string, password: string) => Promise<boolean>;
    signOut: () => Promise<void>;
    /** The server said the sign-in ended. */
    expire: (message?: string) => void;
    /** The person replaced their one-time password. */
    passwordChanged: () => void;
  };
}

function savedToken(): Saved | null {
  const s = readJson<Saved>(AUTH_KEY);
  if (!s || typeof s.token !== 'string' || typeof s.expiresAt !== 'string') return null;
  return Date.parse(s.expiresAt) > Date.now() ? s : null;
}

/** A normal account is held in its own seat; the super admin is free to switch. */
function seatFor(user: AuthUser | null): void {
  const locked = user && !user.superAdmin && user.personaId && personaById(user.personaId) ? user.personaId : null;
  useStore.getState().actions.lockSeat(locked);
}

function forget(): void {
  removeKey(AUTH_KEY);
  setApiToken(null);
}

const initial = typeof window !== 'undefined' ? savedToken() : null;
if (initial) setApiToken(initial.token);

export const useAuth = create<AuthState>()((set, get) => {
  const signedOut = (error: string | null) => {
    forget();
    seatFor(null);
    set({ status: 'signedOut', user: null, screens: {}, error, busy: false });
  };

  return {
    status: initial ? 'checking' : 'signedOut',
    user: null,
    screens: {},
    error: null,
    busy: false,
    actions: {
      restore: async () => {
        if (!savedToken()) {
          if (get().status === 'checking') signedOut(null);
          wakeApi();
          return;
        }
        const me = await fetchMe();
        if (me.ok) {
          seatFor(me.data.user);
          set({ status: 'signedIn', user: me.data.user, screens: me.data.screens, error: null });
          return;
        }
        // A 401 means the sign-in ended; anything else (server asleep, offline) keeps the token for next time.
        if (me.status === 401) signedOut('Your sign-in has ended. Sign in again.');
        else {
          seatFor(null);
          set({ status: 'signedOut', user: null, screens: {}, error: me.message, busy: false });
        }
      },
      signIn: async (username, password) => {
        if (get().busy) return false;
        set({ busy: true, error: null });
        const r = await login(username, password);
        if (!r.ok) {
          set({ busy: false, error: r.message });
          return false;
        }
        writeJson(AUTH_KEY, { token: r.data.token, expiresAt: r.data.expiresAt } satisfies Saved);
        setApiToken(r.data.token);
        seatFor(r.data.user);
        set({ status: 'signedIn', user: r.data.user, screens: r.data.screens, error: null, busy: false });
        return true;
      },
      signOut: async () => {
        await logout();
        signedOut(null);
      },
      expire: (message = 'Your sign-in has ended. Sign in again.') => {
        if (get().status === 'signedIn') signedOut(message);
      },
      passwordChanged: () => {
        const user = get().user;
        if (user?.mustChangePassword) set({ user: { ...user, mustChangePassword: false } });
      },
    },
  };
});

setUnauthorizedHandler(() => useAuth.getState().actions.expire());

export function useSuperAdmin(): boolean {
  return useAuth((s) => s.user?.superAdmin === true);
}

export function useAuthUser(): AuthUser | null {
  return useAuth((s) => s.user);
}

export function useScreenRules(): ScreenRules {
  return useAuth((s) => s.screens);
}
