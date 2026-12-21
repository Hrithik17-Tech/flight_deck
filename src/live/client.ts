import type {
  PoaAgent, PoaAsk, PoaDesignTask, PoaFlow, PoaIncident, PoaMe, PoaParsePreview, PoaRun, PoaRunDetail, PoaSummary,
} from './types';

/**
 * Talks to POA over its HTTP API. The login is POA's own session cookie, so no token ever sits in the browser's code.
 * POA lives under /poa on FlightDeck's address (its paths after that are POA's own /api/...), apart from FlightDeck's
 * own API at /api: the dev and preview servers forward /poa to POA_PROXY_TARGET (see vite.config.ts), and a deployed
 * host does the same with a rewrite. VITE_POA_URL points at POA directly instead.
 *
 * Writes go to POA, never to an agent: POA records who decided (its signed-in user), checks the decision is still
 * open, and passes it on. FlightDeck keeps no copy of its own; after a write it reads POA again.
 */

const DIRECT = (import.meta.env.VITE_POA_URL as string | undefined)?.trim().replace(/\/$/, '') ?? '';
const BASE = DIRECT || '/poa';

export class PoaError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** A double-clicked single-file build has no server to ask. */
export function liveAvailable(): boolean {
  return DIRECT !== '' || (typeof location !== 'undefined' && location.protocol !== 'file:');
}

/** A URL on POA (for links and design previews that open in their own frame or tab). */
export function poaUrl(path: string): string {
  return BASE + path;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const form = typeof FormData !== 'undefined' && init?.body instanceof FormData;
  let r: Response;
  try {
    r = await fetch(BASE + path, {
      credentials: DIRECT ? 'include' : 'same-origin',
      ...init,
      headers: { Accept: 'application/json', ...(init?.body && !form ? { 'Content-Type': 'application/json' } : {}) },
    });
  } catch {
    throw new PoaError('POA cannot be reached', 0);
  }
  if (!r.ok) {
    let detail = r.statusText;
    try {
      const body = (await r.json()) as { detail?: unknown };
      // FastAPI's 422 lists the fields: say which ones
      detail = typeof body.detail === 'string' ? body.detail
        : Array.isArray(body.detail) ? body.detail.map((d: { msg?: string; loc?: unknown[] }) => `${(d.loc ?? []).slice(-1)[0] ?? ''}: ${d.msg ?? ''}`).join('; ')
        : detail;
    } catch {
      /* not JSON */
    }
    throw new PoaError(detail || `HTTP ${r.status}`, r.status);
  }
  const type = r.headers.get('content-type') ?? '';
  return (type.includes('json') ? await r.json() : await r.text()) as T;
}

const post = <T = { ok: boolean }>(path: string, body?: unknown) =>
  call<T>(path, { method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body ?? {}) });

const run = (rid: string) => `/api/runs/${encodeURIComponent(rid)}`;

export const poa = {
  // ---------------------------------------------------------------- reading
  me: () => call<PoaMe>('/api/me'),
  login: (token: string) => post<{ user: string }>('/api/login', { token }),
  /** Sign in with the FlightDeck session: POA asks FlightDeck's API whose it is and keeps only its own cookie. */
  loginFlightDeck: (token: string) => post<{ user: string }>('/api/login/flightdeck', { token }),
  logout: () => post<unknown>('/api/logout'),
  summary: () => call<PoaSummary>('/api/flow/summary'),
  runs: () => call<PoaRun[]>('/api/runs'),
  agents: () => call<PoaAgent[]>('/api/flow/agents'),
  asks: () => call<PoaAsk[]>('/api/flow/asks'),
  incidents: () => call<PoaIncident[]>('/api/flow/incidents?status=open'),
  flow: (rid: string) => call<PoaFlow>(`${run(rid)}/flow`),
  detail: (rid: string) => call<PoaRunDetail>(run(rid)),
  designs: (rid: string) => call<PoaDesignTask[]>(`${run(rid)}/designs`),

  // ---------------------------------------------------------------- a new request
  /** The file formats POA's parser sub-agents read. */
  formats: () => call<{ id?: string; name: string; extensions: string[] }[]>('/api/formats'),
  /** Check what the parser sub-agents read from files and text. Nothing is stored and no model is called. */
  parse: (form: FormData) => post<PoaParsePreview>('/api/parse', form),
  /** Start a request: title, text, files, an existing project (folder, GitHub URL or .zip), flow=team. */
  create: (form: FormData) => post<{ run_id: string }>('/api/runs', form),
  /** Hosted POA: move a request on by one stage. Safe to call repeatedly. */
  step: (rid: string) => post<{ more?: boolean; busy?: boolean; status?: string }>(`${run(rid)}/step`),

  // ---------------------------------------------------------------- answers and decisions
  answer: (rid: string, askId: string, choices: string[], text: string) =>
    post(`${run(rid)}/asks/${encodeURIComponent(askId)}/answer`, { choices, text }),
  clarify: (rid: string, answers: string) => post(`${run(rid)}/clarify`, { answers }),
  acceptRequirements: (rid: string, reason: string) => post(`${run(rid)}/accept-requirements`, { reason }),
  acceptIntake: (rid: string, reason: string) => post(`${run(rid)}/accept-intake`, { reason }),
  approvePlan: (rid: string, reason: string, acceptIssues: boolean) => post(`${run(rid)}/approve`, { reason, accept_issues: acceptIssues }),
  rejectPlan: (rid: string, feedback: string) => post(`${run(rid)}/reject`, { feedback }),
  change: (rid: string, text: string) => post(`${run(rid)}/change`, { text }),
  task: (rid: string, key: string, action: 'retry' | 'cancel' | 'accept', reason: string) =>
    post(`${run(rid)}/tasks/${encodeURIComponent(key)}/${action}`, { reason }),

  // ---------------------------------------------------------------- the request as a whole
  cancel: (rid: string, reason: string) => post(`${run(rid)}/cancel`, { reason }),
  resume: (rid: string) => post(`${run(rid)}/resume`),
  command: (rid: string, to: string, action: string, taskKey: string, reason: string) =>
    post(`${run(rid)}/flow/command`, { to, action, task_key: taskKey, reason }),
  resolveIncident: (id: string, note: string) => post(`/api/flow/incidents/${encodeURIComponent(id)}/resolve`, { note }),

  // ---------------------------------------------------------------- UI/UX design review
  designFeedback: (rid: string, key: string, text: string, scope: string, regions: string[]) =>
    post<{ feedback_on_version: number }>(`${run(rid)}/designs/${encodeURIComponent(key)}/feedback`, { text, scope, regions }),
  designReject: (rid: string, key: string, reason: string) => post(`${run(rid)}/designs/${encodeURIComponent(key)}/reject`, { reason }),
};
