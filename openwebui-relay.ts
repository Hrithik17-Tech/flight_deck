import type { Plugin } from 'vite';
import spec from './src/data/radarAgents.json';
import { checkMemoryRequest, MEMORY_MAX_UPSTREAM, MEMORY_PATH, memoryCall, memoryQuestion, readMemoryAnswer, readRpc } from './src/integrations/memoryRules';
import { checkChatRequest, checkModelsRequest, filterModels, fromHere, refuse, RELAY_MAX_BODY, type RelayRequest } from './src/integrations/relayRules';

/**
 * FlightDeck's relay to TLE's Open WebUI, on the dev and preview servers only. The browser calls /owui;
 * this adds the API key server-side after the rules in relayRules.ts pass, so the key never reaches the
 * page or the built file. Only the Radar agents, only from this computer and FlightDeck's own page.
 * It also asks the team's project memory on Fit & Size's and Proposal's behalf, with its own key.
 */

export interface OpenWebUIEnv {
  base: string;
  key: string;
}

/** The team's project memory (an MCP server): its URL, project included, and the key. */
export interface ProjectMemoryEnv {
  url: string;
  key: string;
}

// Minimal shapes of Node's request and response (this project has no Node type definitions).
interface Req {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
  on(event: 'data', listener: (chunk: Uint8Array) => void): unknown;
  on(event: 'end', listener: () => void): unknown;
  on(event: 'error', listener: (err: unknown) => void): unknown;
}
interface Res {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(body?: string): unknown;
}
type Handler = (req: Req, res: Res, next: () => void) => void;
interface Middlewares {
  use(handler: Handler): unknown;
}

const ALLOWED: readonly string[] = spec.agents.map((a) => a.id);
/** Each agent that checks project memory, with its fixed question. */
const MEMORY_QUESTIONS: Readonly<Record<string, string>> = Object.fromEntries(
  spec.agents.flatMap((a) => ('memoryQuestion' in a && typeof a.memoryQuestion === 'string' ? [[a.id, a.memoryQuestion]] : [])),
);
const CHAT_TIMEOUT_MS = 60_000;
const MODELS_TIMEOUT_MS = 15_000;
const MEMORY_TIMEOUT_MS = 40_000;
/** Agents with a project memory question still out: one at a time each, so a loop cannot burn the quota. */
let memoryBusy: ReadonlySet<string> = new Set();

const header = (req: Req, name: string): string | undefined => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

function send(res: Res, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function joinText(chunks: readonly Uint8Array[]): string {
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  chunks.reduce((at, c) => {
    all.set(c, at);
    return at + c.length;
  }, 0);
  return new TextDecoder().decode(all);
}

/** The request body as text, or null once it passes RELAY_MAX_BODY. */
function readBody(req: Req): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= RELAY_MAX_BODY) chunks.push(chunk);
    });
    req.on('end', () => resolve(size > RELAY_MAX_BODY ? null : joinText(chunks)));
    req.on('error', reject);
  });
}

/** An upstream reply as text, or null once it passes max bytes (the rest is not read). */
async function readCapped(r: Response, max: number): Promise<string | null> {
  const reader = r.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return joinText(chunks);
    size += value.length;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

async function readJson(r: Response): Promise<unknown> {
  try {
    return await r.json();
  } catch {
    return null;
  }
}

const requestOf = (req: Req): RelayRequest => ({
  method: req.method ?? '', host: header(req, 'host'), origin: header(req, 'origin'), fetchSite: header(req, 'sec-fetch-site'),
  contentType: header(req, 'content-type'), remote: req.socket?.remoteAddress,
});

const detailOf = (body: unknown, status: number): string => {
  const d = typeof body === 'object' && body !== null ? (body as { detail?: unknown }).detail : undefined;
  return typeof d === 'string' ? d.slice(0, 200) : `Open WebUI answered HTTP ${status}.`;
};

async function relay(req: Req, res: Res, path: string, env: OpenWebUIEnv): Promise<void> {
  const r = requestOf(req);
  const auth = { Authorization: `Bearer ${env.key}` };
  if (path === '/owui/api/models') {
    const ok = checkModelsRequest(r);
    if (!ok.ok) return send(res, ok.status, { detail: ok.error });
    const up = await fetch(`${env.base}/api/models`, { headers: auth, redirect: 'error', signal: AbortSignal.timeout(MODELS_TIMEOUT_MS) });
    const body = await readJson(up);
    return up.ok ? send(res, 200, filterModels(body, ALLOWED)) : send(res, up.status, { detail: detailOf(body, up.status) });
  }
  if (path === '/owui/api/chat/completions') {
    const early = r.method !== 'POST' ? refuse(405, 'Use POST.') : fromHere(r);
    if (early) return send(res, early.status, { detail: early.error });
    const checked = checkChatRequest({ ...r, raw: await readBody(req) }, ALLOWED);
    if (!checked.ok) return send(res, checked.status, { detail: checked.error });
    const up = await fetch(`${env.base}/api/chat/completions`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(checked.body),
      redirect: 'error',
      signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
    });
    const body = await readJson(up);
    if (!up.ok) return send(res, up.status, { detail: detailOf(body, up.status) });
    const content = (body as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]?.message?.content;
    // Pass back only the answer's text: nothing else from Open WebUI reaches the page.
    return send(res, 200, { choices: [{ message: { role: 'assistant', content: typeof content === 'string' ? content : '' } }] });
  }
  return send(res, 404, { detail: 'Not a FlightDeck relay path.' });
}

/** Asks project memory the agent's fixed question about its cards; passes back only the answer. */
async function askMemory(req: Req, res: Res, env: ProjectMemoryEnv): Promise<void> {
  const r = requestOf(req);
  const early = r.method !== 'POST' ? refuse(405, 'Use POST.') : fromHere(r);
  if (early) return send(res, early.status, { detail: early.error });
  const checked = checkMemoryRequest({ ...r, raw: await readBody(req) }, MEMORY_QUESTIONS);
  if (!checked.ok) return send(res, checked.status, { detail: checked.error });
  if (memoryBusy.has(checked.agent)) return send(res, 429, { detail: 'Project memory is still answering this agent’s last question.' });
  memoryBusy = new Set([...memoryBusy, checked.agent]);
  try {
    const up = await fetch(env.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.key}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify(memoryCall(checked.agent, memoryQuestion(MEMORY_QUESTIONS[checked.agent], checked.ideas))),
      redirect: 'error',
      signal: AbortSignal.timeout(MEMORY_TIMEOUT_MS),
    });
    if (up.status === 401 || up.status === 403) return send(res, 502, { detail: 'Project memory refused FlightDeck’s key. Check PROJECT_MEMORY_KEY in .env.' });
    if (!up.ok) return send(res, 502, { detail: `Project memory answered with an error (HTTP ${up.status}).` });
    const text = await readCapped(up, MEMORY_MAX_UPSTREAM);
    if (text === null) return send(res, 502, { detail: 'Project memory’s answer was too long.' });
    const answer = readMemoryAnswer(readRpc(text, up.headers.get('content-type') ?? ''));
    return answer ? send(res, 200, answer) : send(res, 502, { detail: 'Project memory answered, but with nothing to use.' });
  } finally {
    memoryBusy = new Set([...memoryBusy].filter((a) => a !== checked.agent));
  }
}

/**
 * With no Open WebUI settings, /owui is left alone and the Radar says its agents are not connected; with
 * no project memory settings, its path is left alone and agents work from their cards only.
 */
export function openWebUIRelay(env: OpenWebUIEnv | undefined, memory?: ProjectMemoryEnv): Plugin {
  const handler: Handler = (req, res, next) => {
    const path = (req.url ?? '').split('?')[0];
    if (path === MEMORY_PATH) {
      if (!memory) return next();
      askMemory(req, res, memory).catch(() => send(res, 502, { detail: 'Project memory could not be reached.' }));
      return;
    }
    if (!env || !path.startsWith('/owui/')) return next();
    relay(req, res, path, env).catch(() => send(res, 502, { detail: 'Open WebUI could not be reached.' }));
  };
  return {
    name: 'flightdeck-openwebui-relay',
    configureServer(server) {
      (server.middlewares as unknown as Middlewares).use(handler);
    },
    configurePreviewServer(server) {
      (server.middlewares as unknown as Middlewares).use(handler);
    },
  };
}
