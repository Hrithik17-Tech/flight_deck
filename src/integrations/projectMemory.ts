import { apiCall } from './api';
import type { Fetch } from './fetchHelpers';
import {
  cleanField,
  isCommit,
  isConfidence,
  isVerdict,
  MEMORY_MAX_IDEAS,
  MEMORY_MAX_PLAIN,
  MEMORY_MAX_TITLE,
  storyKey,
  type MemoryAnswer,
  type MemoryIdea,
} from './memoryRules';

/**
 * The page's side of project memory: before Fit & Size or Proposal gets its job, Flight Control asks
 * the team's project memory what TLE's platform already has. The page sends only the agent and its
 * idea cards to FlightDeck's API (super admin only), which holds the Radar's key and asks every
 * project it is set up for.
 */

const ASK_TIMEOUT_MS = 90_000;

export type MemoryReply = { ok: true; answer: MemoryAnswer } | { ok: false; reason: string };

export interface AskOptions {
  fetchImpl?: Fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const clipTo = (s: string, n: number): string => (s.length > n ? s.slice(0, n) : s);

/** The cards to send: at most three, cleaned and clipped to what the API takes. */
export function memoryIdeas(ideas: readonly MemoryIdea[]): { title: string; plain: string }[] {
  return ideas.slice(0, MEMORY_MAX_IDEAS).map((i) => ({ title: clipTo(cleanField(i.title), MEMORY_MAX_TITLE), plain: clipTo(cleanField(i.plain), MEMORY_MAX_PLAIN) }));
}

function answerOf(body: unknown): MemoryAnswer | null {
  const { text, verdict, confidence, commit, current } = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  if (typeof text !== 'string' || !text.trim()) return null;
  return {
    text,
    ...(isVerdict(verdict) ? { verdict } : {}),
    ...(isConfidence(confidence) ? { confidence } : {}),
    ...(isCommit(commit) ? { commit } : {}),
    ...(typeof current === 'boolean' ? { current } : {}),
  };
}

/** Ask project memory about the cards an agent is working on. Never throws: a failure comes back as a reason. */
export async function askProjectMemory(agent: string, ideas: readonly MemoryIdea[], opts: AskOptions = {}): Promise<MemoryReply> {
  const task = storyKey(ideas);
  const r = await apiCall<unknown>('/api/radar/memory/ask', {
    method: 'POST',
    body: { agent, ideas: memoryIdeas(ideas), ...(task ? { task } : {}) },
    timeoutMs: opts.timeoutMs ?? ASK_TIMEOUT_MS,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (!r.ok) return { ok: false, reason: r.message };
  const answer = answerOf(r.data);
  return answer ? { ok: true, answer } : { ok: false, reason: 'Project memory answered, but with nothing to use.' };
}
