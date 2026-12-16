import { detailOf, either, isTimeout, readJson, type Fetch } from './fetchHelpers';
import { cleanField, isCommit, isVerdict, MEMORY_MAX_IDEAS, MEMORY_MAX_PLAIN, MEMORY_MAX_TITLE, MEMORY_PATH, type MemoryAnswer, type MemoryIdea } from './memoryRules';

export { MEMORY_PATH } from './memoryRules';

/**
 * The page's side of project memory: before Fit & Size or Proposal gets its job, Flight Control asks the
 * team's project memory what TLE's platform already has. The page sends only the agent and its idea
 * cards to FlightDeck's relay, which holds the key and asks the fixed question (memoryRules.ts).
 */

const ASK_TIMEOUT_MS = 45_000;

export type MemoryReply = { ok: true; answer: MemoryAnswer } | { ok: false; reason: string };

export const MEMORY_NOT_SET_UP = 'Project memory is not set up here. Put PROJECT_MEMORY_URL and PROJECT_MEMORY_KEY in .env and run npm run dev or npm run preview.';

const clipTo = (s: string, n: number): string => (s.length > n ? s.slice(0, n) : s);

/** The cards to send: at most three, clipped to what the relay takes. */
export function memoryIdeas(ideas: readonly MemoryIdea[]): MemoryIdea[] {
  return ideas.slice(0, MEMORY_MAX_IDEAS).map((i) => ({ title: clipTo(cleanField(i.title), MEMORY_MAX_TITLE), plain: clipTo(cleanField(i.plain), MEMORY_MAX_PLAIN) }));
}

function answerOf(body: unknown): MemoryAnswer | null {
  const { text, verdict, commit, current } = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  if (typeof text !== 'string' || !text.trim()) return null;
  return {
    text,
    ...(isVerdict(verdict) ? { verdict } : {}),
    ...(isCommit(commit) ? { commit } : {}),
    ...(typeof current === 'boolean' ? { current } : {}),
  };
}

/** Ask project memory about the cards an agent is working on. Never throws: a failure comes back as a reason. */
export async function askProjectMemory(agent: string, ideas: readonly MemoryIdea[], fetchImpl: Fetch = fetch, timeoutMs = ASK_TIMEOUT_MS, signal?: AbortSignal): Promise<MemoryReply> {
  try {
    const res = await fetchImpl(MEMORY_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent, ideas: memoryIdeas(ideas) }),
      signal: either(signal, timeoutMs),
    });
    const body = await readJson(res);
    if (body === undefined) return { ok: false, reason: MEMORY_NOT_SET_UP };
    if (!res.ok) return { ok: false, reason: detailOf(body) || `Project memory answered with an error (HTTP ${res.status}).` };
    const answer = answerOf(body);
    return answer ? { ok: true, answer } : { ok: false, reason: 'Project memory answered, but with nothing to use.' };
  } catch (e) {
    return { ok: false, reason: isTimeout(e) ? 'Project memory took too long to answer.' : 'Project memory could not be reached.' };
  }
}
