/** Small helpers the page's calls to FlightDeck's relay share. */

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export const timeout = (ms: number): AbortSignal | undefined => (typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : undefined);

/** The caller's signal (e.g. the page closing) and the timeout, whichever fires first. */
export function either(signal: AbortSignal | undefined, ms: number): AbortSignal | undefined {
  const t = timeout(ms);
  const any = (AbortSignal as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
  if (signal && t && typeof any === 'function') return any([signal, t]);
  return signal ?? t;
}

/** The JSON body, or undefined when the answer is not JSON (no relay: a page or a plain 404). */
export async function readJson(res: Response): Promise<unknown> {
  if (!(res.headers.get('content-type') ?? '').includes('application/json')) return undefined;
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

export const detailOf = (body: unknown): string => {
  const detail = typeof body === 'object' && body !== null ? (body as { detail?: unknown }).detail : undefined;
  return typeof detail === 'string' ? detail : '';
};

export const isTimeout = (e: unknown): boolean => e instanceof DOMException && (e.name === 'TimeoutError' || e.name === 'AbortError');
