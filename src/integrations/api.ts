import { either, isTimeout, type Fetch } from './fetchHelpers';

/**
 * FlightDeck's API (flight_deck_backend): sign-in, and the Opportunity Radar's agents and project
 * memory. Its address is baked in at build time from VITE_API_BASE_URL; empty means the same
 * address as the page, which is how `npm run dev` reaches the API through Vite's proxy.
 */

const RAW_BASE = import.meta.env.VITE_API_BASE_URL;
export const API_BASE = typeof RAW_BASE === 'string' ? RAW_BASE.trim().replace(/\/+$/, '') : '';

export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

/** The signed-in account's token. Held here so every call can send it; set only by the auth store. */
let token: string | null = null;
let onUnauthorized: (() => void) | null = null;

export function setApiToken(next: string | null): void {
  token = next;
}

/** The signed-in account's token, for POA to check with FlightDeck's API (signing in to POA without a code). */
export function apiToken(): string | null {
  return token;
}

/** Called when the API says the sign-in has ended, so the app can show the sign-in page again. */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string; message: string };

export const NOT_CONNECTED = 'FlightDeck’s server is not connected here. Build the app with VITE_API_BASE_URL set to the API’s address, or run the API next to npm run dev.';

const DEFAULT_TIMEOUT_MS = 75_000;

interface CallOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  /** A form upload (files): sent as multipart, with the browser setting its own Content-Type. */
  form?: FormData;
  fetchImpl?: Fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const failure = (status: number, code: string, message: string): ApiResult<never> => ({ ok: false, status, code, message });

/**
 * One call to the API. Never throws: a failure comes back as a plain reason. A 401 while signed
 * in means the sign-in ended, and the auth store is told.
 */
export async function apiCall<T>(path: string, opts: CallOptions = {}): Promise<ApiResult<T>> {
  const { method = 'GET', body, form, fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS, signal } = opts;
  const sentToken = token;
  let res: Response;
  try {
    res = await fetchImpl(apiUrl(path), {
      method,
      headers: {
        ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}),
        ...(sentToken ? { Authorization: `Bearer ${sentToken}` } : {}),
      },
      ...(form ? { body: form } : body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: either(signal, timeoutMs),
    });
  } catch (e) {
    return isTimeout(e)
      ? failure(0, 'timeout', 'FlightDeck’s server took too long to answer. On Render’s free plan it can take a minute to wake up: try again.')
      : failure(0, 'unreachable', 'FlightDeck’s server could not be reached. Check your connection and try again.');
  }
  if (!(res.headers.get('content-type') ?? '').includes('application/json')) return failure(res.status, 'not_connected', NOT_CONNECTED);
  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch {
    return failure(res.status, 'not_connected', NOT_CONNECTED);
  }
  const envelope = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as { success?: unknown; data?: unknown; error?: { code?: unknown; message?: unknown } };
  if (res.ok && envelope.success === true) return { ok: true, data: envelope.data as T };
  if (res.status === 401 && sentToken && sentToken === token) onUnauthorized?.();
  const code = typeof envelope.error?.code === 'string' ? envelope.error.code : 'error';
  const message = typeof envelope.error?.message === 'string' ? envelope.error.message : `FlightDeck’s server answered with an error (HTTP ${res.status}).`;
  return failure(res.status, code, message);
}
