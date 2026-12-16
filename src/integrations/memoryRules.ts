/**
 * What the app shares with FlightDeck's API about the team's project memory (a code knowledge graph
 * of TLE's projects). The API holds the key, asks the agent's fixed question and reads the answer
 * (flight_deck_backend src/radar/memoryRules.ts); the app only sends the agent and its idea cards,
 * cleaned here first. Pure.
 */

export const MEMORY_MAX_IDEAS = 3;
export const MEMORY_MAX_TITLE = 120;
export const MEMORY_MAX_PLAIN = 300;

export interface MemoryIdea {
  /** The card's id, eg employer-desk. Sent as the story key RADAR-<id>, so project memory's log can trace it. */
  id?: string;
  title: string;
  plain: string;
}

export type Confidence = 'checked' | 'unconfirmed';

/** What project memory said, ready to hand to an agent. */
export interface MemoryAnswer {
  text: string;
  /** exists, partial or missing. */
  verdict?: string;
  /** checked: backed by real evidence. unconfirmed: a lead to verify before relying on it. */
  confidence?: Confidence;
  /** The code graph commit it answered from. */
  commit?: string;
  /** False when the graph is behind the code. */
  current?: boolean;
}

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const PHONE = /(\+?91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b|\b\d{11,}\b/g;

/** One line, no control characters, and no email address or phone number leaves FlightDeck. */
export function cleanField(s: string): string {
  return s
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(EMAIL, '[email removed]')
    .replace(PHONE, '[number removed]')
    .replace(/\s+/g, ' ')
    .trim();
}

export const isVerdict = (v: unknown): v is string => typeof v === 'string' && /^[a-z-]{1,20}$/.test(v);
export const isCommit = (v: unknown): v is string => typeof v === 'string' && /^[\w.-]{1,64}$/.test(v);
export const isConfidence = (v: unknown): v is Confidence => v === 'checked' || v === 'unconfirmed';

/** The guide's story key for a card: RADAR-<id>, or undefined when the card has no usable id. */
export function storyKey(ideas: readonly MemoryIdea[]): string | undefined {
  const id = ideas[0]?.id?.replace(/[^A-Za-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
  return id ? `RADAR-${id}` : undefined;
}
