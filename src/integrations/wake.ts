import { timeout, type Fetch } from './fetchHelpers';

/**
 * Render's free plan puts FlightDeck's API to sleep after 15 quiet minutes. Calls that carry a token
 * or JSON make the browser ask permission first (a CORS preflight), and while the API is down Render
 * answers that itself with a 502, which the browser reports as a CORS error. So before the first call,
 * and after a quiet spell, ask the open health page, which needs no preflight, until the API answers.
 */

/** Heard from it this recently: it is awake. Shorter than Render's 15 minutes. */
const FRESH_MS = 10 * 60_000;
const WAKE_BUDGET_MS = 75_000;
const PAUSE_MS = 3_000;

let lastAnswerAt = 0;
let waking: Promise<boolean> | null = null;

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export const isOffline = (): boolean => typeof navigator !== 'undefined' && navigator.onLine === false;

export function heardFromServer(): void {
  lastAnswerAt = Date.now();
}

/** A call was cut off: check the server is up before the next one. */
export function lostServer(): void {
  lastAnswerAt = 0;
}

async function knock(base: string, ms: number, fetchImpl: Fetch): Promise<boolean> {
  try {
    // Any answer the page may read will do: Render's own 502 has no CORS header, so it lands in the catch.
    // An answer that isn't the API's (a wrong address) is reported by the call that follows.
    await fetchImpl(`${base}/healthz`, { cache: 'no-store', signal: timeout(ms) });
    return true;
  } catch {
    return false; // Still asleep or restarting: wake() tries again until its time is up.
  }
}

async function wake(base: string, fetchImpl: Fetch): Promise<boolean> {
  const until = Date.now() + WAKE_BUDGET_MS;
  while (!isOffline() && Date.now() < until) {
    if (await knock(base, until - Date.now(), fetchImpl)) {
      heardFromServer();
      return true;
    }
    await pause(PAUSE_MS);
  }
  return false;
}

/**
 * True once the API at `base` is up; false if it isn't within maxWaitMs or this device is offline.
 * Calls made together share one wake-up. An empty base is the page's own address: nothing to wake.
 */
export function serverAwake(base: string, maxWaitMs: number, fetchImpl: Fetch): Promise<boolean> {
  if (!base || Date.now() - lastAnswerAt < FRESH_MS) return Promise.resolve(true);
  waking ??= wake(base, fetchImpl).finally(() => {
    waking = null;
  });
  return Promise.race([waking, pause(maxWaitMs).then(() => false)]);
}
