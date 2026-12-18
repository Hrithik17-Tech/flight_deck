import spec from '../data/radarAgents.json';
import { apiCall } from './api';
import type { Fetch } from './fetchHelpers';

/**
 * FlightDeck's Radar agents live in TLE's Open WebUI. The browser never holds Open WebUI's key: it
 * asks FlightDeck's API (flight_deck_backend, super admin only), which checks the request, adds the
 * key and passes back only the agent's reply. With no API, the Radar says its agents are not
 * connected and shows its sample text.
 */

export const MAX_REPLY_CHARS = 600;
/** The API waits up to 60 s for Open WebUI; allow for the hop and a sleeping server. */
const ASK_TIMEOUT_MS = 90_000;
const CHECK_TIMEOUT_MS = 30_000;

export interface RadarAgent {
  id: string;
  crewId: string;
  name: string;
  baseModel: string;
  /** True when Flight Control checks the team's project memory before handing this agent its job. */
  memory: boolean;
}

export type AgentReply = { ok: true; text: string } | { ok: false; reason: string };
export type AgentCheck = { ok: true; ready: string[]; missing: string[] } | { ok: false; reason: string };

export const RADAR_AGENTS: readonly RadarAgent[] = spec.agents.map((a) => ({ id: a.id, crewId: a.crewId, name: a.name, baseModel: a.baseModel, memory: 'memoryQuestion' in a }));

export interface CallOptions {
  fetchImpl?: Fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export function agentForCrew(crewId: string): RadarAgent | undefined {
  return RADAR_AGENTS.find((a) => a.crewId === crewId);
}

/** "FlightDeck Market Scout" → "Market Scout". */
export function shortAgentName(agent: RadarAgent): string {
  return agent.name.replace(/^FlightDeck\s+/, '');
}

/** An agent's reply, tidied to one paragraph and capped; null if there is no text. */
export function tidyReply(content: unknown): string | null {
  if (typeof content !== 'string') return null;
  const text = content.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.length > MAX_REPLY_CHARS ? `${text.slice(0, MAX_REPLY_CHARS - 1).trimEnd()}…` : text;
}

const optionsOf = (o: CallOptions, fallbackMs: number) => ({
  timeoutMs: o.timeoutMs ?? fallbackMs,
  ...(o.fetchImpl ? { fetchImpl: o.fetchImpl } : {}),
  ...(o.signal ? { signal: o.signal } : {}),
});

/** Ask one Radar agent to do one job. Never throws: a failure comes back as a plain reason. */
export async function askAgent(model: string, prompt: string, opts: CallOptions = {}): Promise<AgentReply> {
  const r = await apiCall<{ text?: unknown }>('/api/radar/agents/ask', { method: 'POST', body: { agent: model, prompt }, ...optionsOf(opts, ASK_TIMEOUT_MS) });
  if (!r.ok) return { ok: false, reason: r.message };
  const text = tidyReply(r.data?.text);
  return text ? { ok: true, text } : { ok: false, reason: 'The agent answered, but not with a reply.' };
}

const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((id): id is string => typeof id === 'string' && RADAR_AGENTS.some((a) => a.id === id)) : []);

/** Which Radar agents Open WebUI has, according to FlightDeck's API. Never throws. */
export async function checkAgents(opts: CallOptions = {}): Promise<AgentCheck> {
  const r = await apiCall<{ ready?: unknown; missing?: unknown }>('/api/radar/agents', optionsOf(opts, CHECK_TIMEOUT_MS));
  if (!r.ok) return { ok: false, reason: r.message };
  const ready = ids(r.data?.ready);
  return { ok: true, ready, missing: RADAR_AGENTS.filter((a) => !ready.includes(a.id)).map((a) => a.id) };
}
