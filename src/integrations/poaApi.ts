import { z } from 'zod';
import { apiCall, type ApiResult } from './api';

/**
 * Requests to POA, through FlightDeck's server. The server checks FlightDeck's rules (who may raise, see,
 * answer and decide what) and passes each action to POA's agent in TLE's Open WebUI on the person's behalf.
 * The page holds no POA or Open WebUI key. POA's agent works with a model, so a write takes from a few
 * seconds to a couple of minutes: the calls below wait that long.
 */

/** Long enough for POA's agent to read a big request and take its first steps. */
const WRITE_TIMEOUT_MS = 300_000;
const READ_TIMEOUT_MS = 170_000;

const Request = z.object({
  requestId: z.string(),
  title: z.string(),
  askedBy: z.number().nullable(),
  askedByName: z.string(),
  status: z.string(),
  stage: z.string(),
  summary: z.string(),
  needsPeople: z.boolean(),
  createdAt: z.string(),
  seenAt: z.string(),
});
export type PoaRequest = z.infer<typeof Request>;

const Option = z.object({ id: z.string(), label: z.string(), detail: z.string(), suggested: z.boolean() });
export type PoaOption = z.infer<typeof Option>;

const Question = z.object({
  id: z.string(),
  /** team: answer with its options or words. gate: one of POA's decisions (approve, reject, ...). */
  source: z.enum(['team', 'gate']),
  kind: z.string(),
  prompt: z.string(),
  options: z.array(Option),
  multi: z.boolean(),
  allowText: z.boolean(),
  context: z.record(z.string(), z.unknown()),
  /** Plain words: who decides this one. */
  who: z.string(),
  /** Whether the signed-in person may (worked out by the server). */
  canAnswer: z.boolean(),
  /** By name: who may answer or decide it. */
  people: z.array(z.string()).default([]),
});
export type PoaQuestion = z.infer<typeof Question>;

const AgentState = z.object({ agent: z.string(), state: z.string(), message: z.string(), task: z.string() });
export type PoaAgentState = z.infer<typeof AgentState>;

/** A live address is shown as a link: only a plain https:// address is kept (the server checks it too). */
const LiveUrl = z.string().transform((u) => (/^https:\/\/[^\s]+$/i.test(u) ? u : ''));

const PoaEvent = z.object({
  id: z.number(),
  requestId: z.string(),
  at: z.string(),
  actorId: z.number().nullable(),
  actorName: z.string(),
  kind: z.string(),
  questionKind: z.string(),
  question: z.string(),
  decision: z.string(),
  note: z.string(),
});
/** One thing that happened to a request: raised, answered, decided (with the person's words), cancelled, POA moved it. */
export type PoaEvent = z.infer<typeof PoaEvent>;

const View = z.object({
  request: Request,
  status: z.string(),
  stage: z.string(),
  summary: z.string(),
  error: z.string(),
  liveUrl: LiveUrl,
  costUsd: z.number(),
  problems: z.array(z.unknown()),
  agents: z.array(AgentState),
  scope: z.record(z.string(), z.unknown()),
  questions: z.array(Question),
  trimmed: z.string(),
  can: z.object({ cancel: z.boolean() }),
  fetchedAt: z.string(),
  /** Oldest first. */
  history: z.array(PoaEvent).default([]),
});
export type PoaView = z.infer<typeof View>;

const Me = z.object({
  connected: z.boolean(),
  can: z.object({ raise: z.boolean(), seeAll: z.boolean() }),
  rules: z.record(z.string(), z.object({ who: z.string(), you: z.boolean() })),
});
export type PoaMe = z.infer<typeof Me>;

const WaitingItem = z.object({
  requestId: z.string(),
  title: z.string(),
  status: z.string(),
  /** Who raised the request. */
  askedBy: z.string(),
  id: z.string(),
  kind: z.string(),
  question: z.string(),
  /** Plain words: who decides this kind. */
  who: z.string(),
});
/** One thing a person is waiting on: a question or decision on a request they may see, that they may answer. */
export type PoaWaitingItem = z.infer<typeof WaitingItem>;

const ListSchema = z.object({ requests: z.array(Request) });
const RaisedSchema = z.object({ request: Request });
const ViewSchema = z.object({ view: View });
const ResultSchema = z.object({ result: z.unknown() });
const WaitingSchema = z.object({ items: z.array(WaitingItem), count: z.number(), at: z.string() });
const UpdateItem = PoaEvent.extend({ title: z.string() });
/** Something that happened to one of this person's own requests, done by someone else or by POA. */
export type PoaUpdate = z.infer<typeof UpdateItem>;
const UpdatesSchema = z.object({ items: z.array(UpdateItem), count: z.number(), at: z.string() });

const BAD_ANSWER = 'FlightDeck’s server answered in a way this page does not understand. Reload the page.';

function checked<T>(r: ApiResult<unknown>, schema: z.ZodType<T, z.ZodTypeDef, unknown>): ApiResult<T> {
  if (!r.ok) return r;
  const parsed = schema.safeParse(r.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, status: 200, code: 'bad_answer', message: BAD_ANSWER };
}

/** A write that ran out of time may still have reached POA: the page says "still checking", never "not taken". */
export const mayStillHappen = (r: { code?: string; status?: number; message?: string }): boolean =>
  r.code === 'timeout' || r.code === 'poa_slow' || r.status === 504 || /took too long|may still have moved on/i.test(r.message ?? '');

const id = (rid: string) => `/api/poa/requests/${encodeURIComponent(rid)}`;

export const poaMe = async (): Promise<ApiResult<PoaMe>> => checked(await apiCall('/api/poa/me'), Me);

export const listPoaRequests = async (): Promise<ApiResult<{ requests: PoaRequest[] }>> => checked(await apiCall('/api/poa/requests'), ListSchema);

export const raisePoaRequest = async (title: string, description: string): Promise<ApiResult<{ request: PoaRequest }>> =>
  checked(await apiCall('/api/poa/requests', { method: 'POST', body: { title, description }, timeoutMs: WRITE_TIMEOUT_MS }), RaisedSchema);

export const loadPoaRequest = async (rid: string, fresh = false): Promise<ApiResult<{ view: PoaView }>> =>
  checked(await apiCall(`${id(rid)}${fresh ? '?fresh=1' : ''}`, { timeoutMs: READ_TIMEOUT_MS }), ViewSchema);

export const answerPoa = async (rid: string, questionId: string, choices: string[], text: string): Promise<ApiResult<z.infer<typeof ResultSchema>>> =>
  checked(await apiCall(`${id(rid)}/answer`, { method: 'POST', body: { questionId, choices, text }, timeoutMs: WRITE_TIMEOUT_MS }), ResultSchema);

export const decidePoa = async (rid: string, questionId: string, decision: string, note: string): Promise<ApiResult<z.infer<typeof ResultSchema>>> =>
  checked(await apiCall(`${id(rid)}/decide`, { method: 'POST', body: { questionId, decision, note }, timeoutMs: WRITE_TIMEOUT_MS }), ResultSchema);

export const cancelPoa = async (rid: string, reason: string): Promise<ApiResult<z.infer<typeof ResultSchema>>> =>
  checked(await apiCall(`${id(rid)}/cancel`, { method: 'POST', body: { reason }, timeoutMs: WRITE_TIMEOUT_MS }), ResultSchema);

/** Everything POA waits on this person for, across their requests (one shared read of POA on the server). */
export const poaWaiting = async (fresh = false): Promise<ApiResult<z.infer<typeof WaitingSchema>>> =>
  checked(await apiCall(`/api/poa/waiting${fresh ? '?fresh=1' : ''}`, { timeoutMs: READ_TIMEOUT_MS }), WaitingSchema);

/** What others and POA did to this person's own requests since a moment (newest first). No POA call: FlightDeck's records. */
export const poaUpdates = async (sinceIso: string): Promise<ApiResult<z.infer<typeof UpdatesSchema>>> =>
  checked(await apiCall(`/api/poa/updates${sinceIso ? `?since=${encodeURIComponent(sinceIso)}` : ''}`), UpdatesSchema);
