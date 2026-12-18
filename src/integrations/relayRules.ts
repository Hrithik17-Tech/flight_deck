/**
 * The rules FlightDeck's Open WebUI relay (openwebui-relay.ts) applies before it adds the API key:
 * only this computer, only FlightDeck's own page, only the Radar agents, only one short question.
 * Pure, so they are unit-tested; the relay itself only moves bytes.
 */

export const RELAY_MAX_BODY = 32_000;
export const RELAY_MAX_PROMPT = 8_000;

export interface RelayRequest {
  method: string;
  host?: string;
  origin?: string;
  /** The browser's Sec-Fetch-Site header, when it sends one. */
  fetchSite?: string;
  contentType?: string;
  /** The caller's socket address. Headers can be faked; this cannot. */
  remote?: string;
}

export interface ChatBody {
  model: string;
  stream: false;
  messages: [{ role: 'user'; content: string }];
}

export type RelayRefusal = { ok: false; status: number; error: string };

export const refuse = (status: number, error: string): RelayRefusal => ({ ok: false, status, error });

export function isLoopback(address: string): boolean {
  return /^(127(\.\d{1,3}){3}|::1|::ffff:127(\.\d{1,3}){3})$/i.test(address);
}

export function isLocalHost(host: string | undefined): boolean {
  return !!host && /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i.test(host);
}

/** Only this computer, and only FlightDeck's own page (a local tool with no Origin is fine). */
export function fromHere(r: RelayRequest): RelayRefusal | null {
  if (!isLocalHost(r.host) || (r.remote !== undefined && !isLoopback(r.remote))) return refuse(403, 'Only this computer may use FlightDeck’s relay.');
  if (r.origin !== undefined && r.origin !== `http://${r.host}`) return refuse(403, 'Only FlightDeck’s own page may use the relay.');
  if (r.fetchSite !== undefined && r.fetchSite !== 'same-origin') return refuse(403, 'Only FlightDeck’s own page may use the relay.');
  return null;
}

export function checkModelsRequest(r: RelayRequest): { ok: true } | RelayRefusal {
  if (r.method !== 'GET') return refuse(405, 'Use GET.');
  return fromHere(r) ?? { ok: true };
}

/** A chat request, rebuilt with nothing but the model, one user message and stream off. */
export function checkChatRequest(r: RelayRequest & { raw: string | null }, allowed: readonly string[]): { ok: true; body: ChatBody } | RelayRefusal {
  if (r.method !== 'POST') return refuse(405, 'Use POST.');
  const where = fromHere(r);
  if (where) return where;
  if (!(r.contentType ?? '').toLowerCase().includes('application/json')) return refuse(415, 'Send JSON.');
  if (r.raw === null) return refuse(413, 'Too big.');
  let body: unknown;
  try {
    body = JSON.parse(r.raw);
  } catch {
    return refuse(400, 'Not valid JSON.');
  }
  const { model, messages } = (typeof body === 'object' && body !== null ? body : {}) as { model?: unknown; messages?: unknown };
  if (typeof model !== 'string' || !allowed.includes(model)) return refuse(403, 'Only FlightDeck’s Radar agents may be called.');
  if (!Array.isArray(messages) || messages.length !== 1) return refuse(400, 'Send exactly one question.');
  const m = messages[0] as { role?: unknown; content?: unknown } | null;
  if (m?.role !== 'user' || typeof m.content !== 'string' || m.content.length === 0 || m.content.length > RELAY_MAX_PROMPT) {
    return refuse(400, 'Send one user question of a sensible length.');
  }
  return { ok: true, body: { model, stream: false, messages: [{ role: 'user', content: m.content }] } };
}

/** Only the Radar agents' ids from Open WebUI's model list; nothing else on the server is shown. */
export function filterModels(body: unknown, allowed: readonly string[]): { data: { id: string }[] } {
  const data = typeof body === 'object' && body !== null ? (body as { data?: unknown }).data : undefined;
  const ids = Array.isArray(data) ? data.map((m) => (m as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === 'string' && allowed.includes(id)) : [];
  return { data: ids.map((id) => ({ id })) };
}
