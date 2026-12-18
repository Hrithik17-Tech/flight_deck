import { describe, expect, it } from 'vitest';
import type { MarketSignal } from './market';
import { SECTORS } from './market';
import type { RankedOpportunity } from './opportunity';
import { BLIP_MAX, BLIP_MIN, layoutBlips, RING_BAND, ringOf, SCOPE_R, scopeInputs, sectorArc, type Blip, type BlipInput } from './radarScope';
import { istTime } from './time';

const input = (id: string, over: Partial<BlipInput> = {}): BlipInput => ({ id, label: id, sector: 'apps', ring: 'middle', weight: 100, tone: 'opportunity', ...over });

const ranked = (id: string, over: Partial<RankedOpportunity['idea']> = {}, expected = 100_000): RankedOpportunity => ({
  idea: {
    id, title: id, plain: id, kind: 'leak', scout: 'product', signals: ['Q1'], stage: 'scored',
    extraEnrolmentsPerMonth: 1, hoursSavedPerMonth: 0, confidence: 'measured', risk: 'low', buildPeopleDays: 1, runCostPerYear: 0, weeksToProof: 1,
    ...over,
  },
  score: { valuePerYear: expected, confidence: 1, riskFactor: 1, expectedPerYear: expected, firstYearCost: 0, netFirstYear: expected, rank: expected },
});

const signal = (id: string, over: Partial<MarketSignal> = {}): MarketSignal => ({
  id, watch: 'M2', tone: 'watch', on: '1 Jan 2027', at: istTime(2027, 1, 1), headline: id, means: 'm', sourceName: 'n', sourceUrl: 'https://example.org', ...over,
});

describe('rings: how close an idea is to being built', () => {
  it('puts spotted on the outer ring, scored in the middle, and picked or moving in the centre', () => {
    expect(ringOf('spotted')).toBe('outer');
    expect(ringOf('scored')).toBe('middle');
    for (const s of ['board_pick', 'building', 'testing', 'scaled'] as const) expect(ringOf(s), s).toBe('inner');
  });

  it('leaves stopped ideas off the radar', () => {
    expect(ringOf('killed')).toBeNull();
  });

  it('keeps the three ring bands apart, inside the circle', () => {
    const bands = [RING_BAND.inner, RING_BAND.middle, RING_BAND.outer];
    for (const [lo, hi] of bands) {
      expect(lo).toBeGreaterThanOrEqual(0);
      expect(hi).toBeLessThanOrEqual(1);
      expect(lo).toBeLessThan(hi);
    }
    expect(RING_BAND.inner[1]).toBeLessThanOrEqual(RING_BAND.middle[0]);
    expect(RING_BAND.middle[1]).toBeLessThanOrEqual(RING_BAND.outer[0]);
  });
});

describe('sectors split the circle into equal slices', () => {
  it('gives each sector its own 60° slice, clockwise from the top', () => {
    SECTORS.forEach((s, i) => expect(sectorArc(s.id)).toEqual([i * 60, i * 60 + 60]));
  });
});

describe('blip layout', () => {
  const inputs: BlipInput[] = [
    input('a', { weight: 400 }),
    input('b', { weight: 100 }),
    input('c', { weight: 0 }),
    input('d', { sector: 'rules', ring: 'outer', weight: 0, tone: 'signal' }),
    input('e', { sector: 'inside', ring: 'inner' }),
  ];
  const blips = layoutBlips(inputs);

  it('places every blip inside its own sector and ring band', () => {
    for (const b of blips) {
      const [a0, a1] = sectorArc(b.sector);
      const [lo, hi] = RING_BAND[b.ring];
      expect(b.angle, b.id).toBeGreaterThan(a0);
      expect(b.angle, b.id).toBeLessThan(a1);
      expect(b.r, b.id).toBeGreaterThanOrEqual(lo);
      expect(b.r, b.id).toBeLessThanOrEqual(hi);
    }
  });

  it('never puts two blips on the same spot', () => {
    const spots = new Set(blips.map((b) => `${b.angle.toFixed(3)}:${b.r.toFixed(3)}`));
    expect(spots.size).toBe(blips.length);
  });

  it('is the same every time, so the picture does not jump around', () => {
    expect(layoutBlips(inputs)).toEqual(blips);
  });

  it('sizes blips by rupees: the biggest gets the largest dot, zero gets the smallest', () => {
    const size = (id: string) => blips.find((b) => b.id === id)!.size;
    expect(size('a')).toBe(BLIP_MAX);
    expect(size('c')).toBe(BLIP_MIN);
    expect(size('b')).toBeGreaterThan(BLIP_MIN);
    expect(size('b')).toBeLessThan(BLIP_MAX);
  });

  it('copes with nothing to show, and with every weight at zero', () => {
    expect(layoutBlips([])).toEqual([]);
    expect(layoutBlips([input('z', { weight: 0 })])[0].size).toBe(BLIP_MIN);
  });

  it('keeps ten dots in one crowded slice apart: centres at least 10 units from each other', () => {
    const crowd = layoutBlips(Array.from({ length: 10 }, (_, i) => input(`c${i}`, { sector: 'rivals', ring: 'outer' })));
    const xy = (b: Blip) => {
      const a = (b.angle * Math.PI) / 180;
      return { x: SCOPE_R * b.r * Math.sin(a), y: -SCOPE_R * b.r * Math.cos(a) };
    };
    let min = Number.POSITIVE_INFINITY;
    for (let i = 0; i < crowd.length; i++) {
      for (let j = i + 1; j < crowd.length; j++) {
        const p = xy(crowd[i]);
        const q = xy(crowd[j]);
        min = Math.min(min, Math.hypot(p.x - q.x, p.y - q.y));
      }
    }
    expect(min).toBeGreaterThanOrEqual(10);
    for (const b of crowd) {
      expect(b.r).toBeGreaterThanOrEqual(RING_BAND.outer[0]);
      expect(b.r).toBeLessThanOrEqual(RING_BAND.outer[1]);
    }
  });

  it('treats a negative or broken weight as zero', () => {
    const [neg, nan] = layoutBlips([input('n', { weight: -5 }), input('m', { weight: Number.NaN })]);
    expect(neg.size).toBe(BLIP_MIN);
    expect(nan.size).toBe(BLIP_MIN);
  });
});

describe('what goes on the radar', () => {
  it('shows every idea that is not stopped, coloured as an opportunity or a threat', () => {
    const items = scopeInputs(
      [ranked('leak'), ranked('risk', { kind: 'threat', scout: 'market', watches: ['M3'] }), ranked('gone', { stage: 'killed' })],
      [],
    );
    expect(items.map((i) => i.id)).toEqual(['leak', 'risk']);
    expect(items.find((i) => i.id === 'risk')?.tone).toBe('threat');
    expect(items.find((i) => i.id === 'leak')?.tone).toBe('opportunity');
  });

  it('adds outside signals that are not an idea yet as hollow blips on the outer ring', () => {
    const items = scopeInputs([ranked('bet', { kind: 'bet', scout: 'market', watches: ['M4'] })], [signal('linked', { ideaId: 'bet' }), signal('loose', { watch: 'M6' })]);
    expect(items.map((i) => i.id)).toEqual(['bet', 'signal:loose']);
    const loose = items.find((i) => i.id === 'signal:loose')!;
    expect(loose.tone).toBe('signal');
    expect(loose.ring).toBe('outer');
    expect(loose.weight).toBe(0);
  });

  it('weighs an idea by its expected rupees, never below zero', () => {
    const items = scopeInputs([ranked('neg', {}, -50_000), ranked('pos', {}, 80_000)], []);
    expect(items.find((i) => i.id === 'neg')?.weight).toBe(0);
    expect(items.find((i) => i.id === 'pos')?.weight).toBe(80_000);
  });
});
