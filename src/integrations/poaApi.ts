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

export interface PoaRequest {
  requestId: string;
  title: string;
  askedBy: number | null;
  askedByName: string;
  status: string;
  stage: string;
  summary: string;
  needsPeople: boolean;
  createdAt: string;
  seenAt: string;
}

export interface PoaOption {
  id: string;
  label: string;
  detail: string;
  suggested: boolean;
}

export interface PoaQuestion {
  id: string;
  /** team: answer with its options or words. gate: one of POA's decisions (approve, reject, ...). */
  source: 'team' | 'gate';
  kind: string;
  prompt: string;
  options: PoaOption[];
  multi: boolean;
  allowText: boolean;
  context: Record<string, unknown>;
  /** Plain words: who decides this one. */
  who: string;
  /** Whether the signed-in person may (worked out by the server). */
  canAnswer: boolean;
}

export interface PoaAgentState {
  agent: string;
  state: string;
  message: string;
  task: string;
}

export interface PoaView {
  request: PoaRequest;
  status: string;
  stage: string;
  summary: string;
  error: string;
  liveUrl: string;
  costUsd: number;
  problems: unknown[];
  agents: PoaAgentState[];
  scope: Record<string, unknown>;
  questions: PoaQuestion[];
  trimmed: string;
  can: { cancel: boolean };
  fetchedAt: string;
}

export interface PoaMe {
  connected: boolean;
  can: { raise: boolean; seeAll: boolean };
  rules: Record<string, { who: string; you: boolean }>;
}

const id = (rid: string) => `/api/poa/requests/${encodeURIComponent(rid)}`;

export const poaMe = (): Promise<ApiResult<PoaMe>> => apiCall<PoaMe>('/api/poa/me');

export const listPoaRequests = (): Promise<ApiResult<{ requests: PoaRequest[] }>> => apiCall('/api/poa/requests');

export const raisePoaRequest = (title: string, description: string): Promise<ApiResult<{ request: PoaRequest }>> =>
  apiCall('/api/poa/requests', { method: 'POST', body: { title, description }, timeoutMs: WRITE_TIMEOUT_MS });

export const loadPoaRequest = (rid: string, fresh = false): Promise<ApiResult<{ view: PoaView }>> =>
  apiCall(`${id(rid)}${fresh ? '?fresh=1' : ''}`, { timeoutMs: READ_TIMEOUT_MS });

export const answerPoa = (rid: string, questionId: string, choices: string[], text: string): Promise<ApiResult<{ result: unknown }>> =>
  apiCall(`${id(rid)}/answer`, { method: 'POST', body: { questionId, choices, text }, timeoutMs: WRITE_TIMEOUT_MS });

export const decidePoa = (rid: string, questionId: string, decision: string, note: string): Promise<ApiResult<{ result: unknown }>> =>
  apiCall(`${id(rid)}/decide`, { method: 'POST', body: { questionId, decision, note }, timeoutMs: WRITE_TIMEOUT_MS });

export const cancelPoa = (rid: string, reason: string): Promise<ApiResult<{ result: unknown }>> =>
  apiCall(`${id(rid)}/cancel`, { method: 'POST', body: { reason }, timeoutMs: WRITE_TIMEOUT_MS });
