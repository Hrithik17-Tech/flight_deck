import spec from '../data/radarAgents.json';
import { detailOf, either, isTimeout, readJson, timeout, type Fetch } from './fetchHelpers';

/**
 * FlightDeck's Radar agents live in TLE's Open WebUI. The browser never holds the API key: it calls
 * FlightDeck's own server at /owui, and the relay on the dev and preview servers (openwebui-relay.ts)
 * checks the request and adds the key. Opened as a plain file, there is no relay: the Radar then says
 * the agents are not connected and shows its sample text.
 */

export const OWUI_PROXY = '/owui';
export const MAX_REPLY_CHARS = 600;
const ASK_TIMEOUT_MS = 45_000;
const CHECK_TIMEOUT_MS = 15_000;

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

export const NOT_CONNECTED = 'Open WebUI is not connected here. Run FlightDeck with npm run dev or npm run preview, with OPENWEBUI_BASE_URL and OPENWEBUI_API_KEY in .env.';

export function agentForCrew(crewId: string): RadarAgent | undefined {
  return RADAR_AGENTS.find((a) => a.crewId === crewId);
}

/** "FlightDeck Market Scout" → "Market Scout". */
export function shortAgentName(agent: RadarAgent): string {
  return agent.name.replace(/^FlightDeck\s+/, '');
}

/** The first choice's text from an OpenAI-style chat answer, tidied and capped; null if it isn't one. */
export function readCompletion(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const choices = (body as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const content = (choices[0] as { message?: { content?: unknown } } | null)?.message?.content;
  if (typeof content !== 'string') return null;
  const text = content.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.length > MAX_REPLY_CHARS ? `${text.slice(0, MAX_REPLY_CHARS - 1).trimEnd()}…` : text;
}

/** Ask one Radar agent to do one job. Never throws: a failure comes back as a plain reason. */
export async function askAgent(model: string, prompt: string, fetchImpl: Fetch = fetch, timeoutMs = ASK_TIMEOUT_MS, signal?: AbortSignal): Promise<AgentReply> {
  try {
    const res = await fetchImpl(`${OWUI_PROXY}/api/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, stream: false, messages: [{ role: 'user', content: prompt }] }),
      signal: either(signal, timeoutMs),
    });
    const body = await readJson(res);
    if (body === undefined) return { ok: false, reason: NOT_CONNECTED };
    if (res.status === 401 || res.status === 403) return { ok: false, reason: 'Open WebUI refused FlightDeck’s key. Check OPENWEBUI_API_KEY in .env.' };
    if (!res.ok) {
      return { ok: false, reason: /not found/i.test(detailOf(body)) ? 'This agent is not in Open WebUI yet. Run npm run agents:sync.' : `Open WebUI answered with an error (HTTP ${res.status}).` };
    }
    const text = readCompletion(body);
    return text ? { ok: true, text } : { ok: false, reason: 'Open WebUI answered, but not with a chat reply.' };
  } catch (e) {
    return { ok: false, reason: isTimeout(e) ? 'Open WebUI took too long to answer.' : 'Open WebUI could not be reached.' };
  }
}

/** Which Radar agents Open WebUI has. Never throws. */
export async function checkAgents(fetchImpl: Fetch = fetch): Promise<AgentCheck> {
  try {
    const res = await fetchImpl(`${OWUI_PROXY}/api/models`, { signal: timeout(CHECK_TIMEOUT_MS) });
    const body = await readJson(res);
    if (body === undefined) return { ok: false, reason: NOT_CONNECTED };
    if (!res.ok) return { ok: false, reason: res.status === 401 || res.status === 403 ? 'Open WebUI refused FlightDeck’s key.' : `Open WebUI answered with an error (HTTP ${res.status}).` };
    const data = (body as { data?: unknown }).data;
    const ids = new Set(Array.isArray(data) ? data.map((m) => (m as { id?: unknown })?.id).filter((id): id is string => typeof id === 'string') : []);
    return { ok: true, ready: RADAR_AGENTS.filter((a) => ids.has(a.id)).map((a) => a.id), missing: RADAR_AGENTS.filter((a) => !ids.has(a.id)).map((a) => a.id) };
  } catch (e) {
    return { ok: false, reason: isTimeout(e) ? 'Open WebUI took too long to answer.' : 'Open WebUI could not be reached.' };
  }
}
