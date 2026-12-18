import { describe, expect, it } from 'vitest';
import { FAST_LANE_DAYS, isSafeSourceUrl, SECTORS, sectorOf, sectorOfSignal, WATCH_IDS, WATCHES, windowStatus, type MarketSignal } from './market';
import type { Opportunity } from './opportunity';
import { DAY, istTime } from './time';

const idea = (over: Partial<Opportunity> = {}): Opportunity => ({
  id: 'x', title: 'x', plain: 'x', kind: 'gap', scout: 'market', signals: [], stage: 'scored',
  extraEnrolmentsPerMonth: 0, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'low', buildPeopleDays: 0, runCostPerYear: 0, weeksToProof: 1,
  ...over,
});

const signal = (over: Partial<MarketSignal> = {}): MarketSignal => ({
  id: 's', watch: 'M2', tone: 'opportunity', on: '1 Jan 2027', at: istTime(2027, 1, 1), headline: 'h', means: 'm', sourceName: 'n', sourceUrl: 'https://example.org',
  ...over,
});

describe('outside watches M1–M9', () => {
  it('has nine watches, each placed in a known radar sector', () => {
    expect(WATCH_IDS).toEqual(['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9']);
    const sectorIds = new Set(SECTORS.map((s) => s.id));
    for (const id of WATCH_IDS) {
      expect(WATCHES[id].id).toBe(id);
      expect(sectorIds.has(WATCHES[id].sector), id).toBe(true);
    }
  });

  it('keeps M1–M5 meaning what they meant in the Radar plan', () => {
    expect(WATCHES.M1.name).toMatch(/demand/i);
    expect(WATCHES.M2.name).toMatch(/policy/i);
    expect(WATCHES.M3.name).toMatch(/competitor/i);
    expect(WATCHES.M4.name).toMatch(/tender/i);
    expect(WATCHES.M5.name).toMatch(/employer/i);
  });

  it('has six sectors with unique ids, so the radar splits into equal slices', () => {
    expect(SECTORS).toHaveLength(6);
    expect(new Set(SECTORS.map((s) => s.id)).size).toBe(6);
  });
});

describe('which radar sector an idea or signal sits in', () => {
  it('puts inside-scout ideas in Inside TLE and product-scout ideas in Our apps', () => {
    expect(sectorOf(idea({ scout: 'inside' }))).toBe('inside');
    expect(sectorOf(idea({ scout: 'product' }))).toBe('apps');
  });

  it('puts market ideas in the sector of their first watch', () => {
    expect(sectorOf(idea({ scout: 'market', watches: ['M4', 'M1'] }))).toBe(WATCHES.M4.sector);
    expect(sectorOf(idea({ scout: 'market', watches: ['M5'] }))).toBe(WATCHES.M5.sector);
  });

  it('falls back to Rivals and the group for a market idea with no watch', () => {
    expect(sectorOf(idea({ scout: 'market' }))).toBe('rivals');
  });

  it('places a signal by its watch', () => {
    expect(sectorOfSignal(signal({ watch: 'M6' }))).toBe(WATCHES.M6.sector);
  });
});

describe('closing windows and the board’s fast lane', () => {
  const now = istTime(2027, 1, 18, 9);

  it('counts whole days left and keeps far windows out of the fast lane', () => {
    expect(windowStatus(now + 30 * DAY, now)).toEqual({ daysLeft: 30, passed: false, fastLane: false });
  });

  it(`puts a window closing within ${FAST_LANE_DAYS} days in the fast lane`, () => {
    expect(windowStatus(now + 10 * DAY, now)?.fastLane).toBe(true);
    expect(windowStatus(now + FAST_LANE_DAYS * DAY, now)?.fastLane).toBe(true);
    expect(windowStatus(now + (FAST_LANE_DAYS + 1) * DAY, now)?.fastLane).toBe(false);
  });

  it('treats a window closing later today as 0 days left, still in the fast lane', () => {
    expect(windowStatus(now + 3 * 60 * 60 * 1000, now)).toEqual({ daysLeft: 0, passed: false, fastLane: true });
  });

  it('marks a window that has closed as passed, never in the fast lane', () => {
    expect(windowStatus(now - DAY, now)).toEqual({ daysLeft: -1, passed: true, fastLane: false });
  });

  it('counts IST calendar days: a window dated today stays open all day, even if stored as midnight', () => {
    expect(windowStatus(istTime(2027, 1, 18), now)).toEqual({ daysLeft: 0, passed: false, fastLane: true });
    expect(windowStatus(istTime(2027, 1, 19), istTime(2027, 1, 18, 23, 30))).toEqual({ daysLeft: 1, passed: false, fastLane: true });
  });

  it('gives no window for a broken date', () => {
    expect(windowStatus(Number.NaN, now)).toBeNull();
    expect(windowStatus(Number.POSITIVE_INFINITY, now)).toBeNull();
  });
});

describe('source links from outside', () => {
  it('only lets https links through', () => {
    expect(isSafeSourceUrl('https://www.business-standard.com/x')).toBe(true);
    expect(isSafeSourceUrl('http://example.org')).toBe(false);
    expect(isSafeSourceUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeSourceUrl('not a url')).toBe(false);
    expect(isSafeSourceUrl('')).toBe(false);
  });
});
