import { SECTORS, sectorOf, sectorOfSignal, type MarketSignal, type RadarSector } from './market';
import type { OpportunityStage, RankedOpportunity } from './opportunity';

/**
 * The radar picture: slices are where an idea came from (market.ts SECTORS), rings are how close it
 * is to being built. Pure layout, so the picture is the same on every render and easy to test.
 */

export type RadarRing = 'outer' | 'middle' | 'inner';

/** Each ring's band as a share of the radius (0 = centre, 1 = edge). */
export const RING_BAND: Readonly<Record<RadarRing, readonly [number, number]>> = {
  inner: [0.14, 0.38],
  middle: [0.42, 0.66],
  outer: [0.7, 0.94],
};

export const RING_LABEL: Readonly<Record<RadarRing, string>> = {
  outer: 'Spotted',
  middle: 'Scored',
  inner: 'Picked, building or testing',
};

/** The radar's radius in SVG units (ScopeSvg draws at this size). */
export const SCOPE_R = 160;

/** Blip radius in SVG units: the smallest dot, and the dot for the biggest rupee figure on the radar. */
export const BLIP_MIN = 4;
export const BLIP_MAX = 11;

const SLICE = 360 / SECTORS.length;

export function ringOf(stage: OpportunityStage): RadarRing | null {
  if (stage === 'killed') return null;
  if (stage === 'spotted') return 'outer';
  if (stage === 'scored') return 'middle';
  return 'inner';
}

/** A sector's slice in degrees, clockwise from the top. */
export function sectorArc(sector: RadarSector): readonly [number, number] {
  const i = Math.max(0, SECTORS.findIndex((s) => s.id === sector));
  return [i * SLICE, i * SLICE + SLICE];
}

export type BlipTone = 'opportunity' | 'threat' | 'signal';

export interface BlipInput {
  /** Idea id, or "signal:<id>" for a signal that is not an idea yet. */
  id: string;
  label: string;
  sector: RadarSector;
  ring: RadarRing;
  /** Rupees that size the dot (expected, or protected for a threat). */
  weight: number;
  tone: BlipTone;
}

export interface Blip extends BlipInput {
  /** Degrees clockwise from the top. */
  angle: number;
  /** Share of the radius. */
  r: number;
  /** Dot radius in SVG units. */
  size: number;
}

const safeWeight = (w: number): number => (Number.isFinite(w) && w > 0 ? w : 0);

const DEPTHS_SMALL: readonly number[] = [0.2, 0.8, 0.5];
const DEPTHS_CROWDED: readonly number[] = [0.12, 0.62, 0.36, 0.88];

/** Depth within the ring band for the i-th of n blips: one sits in the middle, two alternate, more cycle over three (or four when crowded). */
function depthOf(i: number, n: number): number {
  if (n === 1) return 0.5;
  if (n === 2) return i === 0 ? 0.3 : 0.7;
  const cycle = n > 6 ? DEPTHS_CROWDED : DEPTHS_SMALL;
  return cycle[i % cycle.length];
}

/** Spread blips evenly across their slice; neighbours step in and out within the ring band so dots overlap less. */
export function layoutBlips(inputs: readonly BlipInput[]): Blip[] {
  const max = inputs.reduce((m, b) => Math.max(m, safeWeight(b.weight)), 0);
  const cells = new Map<string, number>();
  for (const b of inputs) cells.set(`${b.sector}|${b.ring}`, (cells.get(`${b.sector}|${b.ring}`) ?? 0) + 1);
  const seen = new Map<string, number>();
  return inputs.map((b) => {
    const key = `${b.sector}|${b.ring}`;
    const n = cells.get(key) ?? 1;
    const i = seen.get(key) ?? 0;
    seen.set(key, i + 1);
    const [a0, a1] = sectorArc(b.sector);
    const [lo, hi] = RING_BAND[b.ring];
    const w = safeWeight(b.weight);
    const size = max > 0 ? BLIP_MIN + (BLIP_MAX - BLIP_MIN) * Math.sqrt(w / max) : BLIP_MIN;
    return { ...b, angle: a0 + ((i + 1) * (a1 - a0)) / (n + 1), r: lo + (hi - lo) * depthOf(i, n), size };
  });
}

/** Everything on the radar: ideas that are not stopped, then outside signals nobody has turned into an idea yet. */
export function scopeInputs(ranked: readonly RankedOpportunity[], signals: readonly MarketSignal[]): BlipInput[] {
  const ideas: BlipInput[] = [];
  for (const { idea, score } of ranked) {
    const ring = ringOf(idea.stage);
    if (!ring) continue;
    ideas.push({ id: idea.id, label: idea.title, sector: sectorOf(idea), ring, weight: safeWeight(score.expectedPerYear), tone: idea.kind === 'threat' ? 'threat' : 'opportunity' });
  }
  const loose: BlipInput[] = signals
    .filter((s) => !s.ideaId)
    .map((s) => ({ id: `signal:${s.id}`, label: s.headline, sector: sectorOfSignal(s), ring: 'outer', weight: 0, tone: 'signal' }));
  return [...ideas, ...loose];
}
