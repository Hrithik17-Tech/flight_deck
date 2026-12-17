import type { Opportunity, WatchId } from './opportunity';
import { DAY, istDayStart } from './time';

/**
 * The outside view of the Opportunity Radar: the market scout's nine watches (M1–M9), the six
 * radar sectors they feed, outside signals, and closing windows. From the Outside-in paper
 * (Build phase/Opportunity Radar/Outside-In_New-Business-for-TLE.docx). Pure and immutable.
 */

/** Where a signal or idea comes from, as a slice of the radar. */
export type RadarSector = 'inside' | 'apps' | 'rules' | 'employers' | 'universities' | 'rivals';

export interface SectorInfo {
  id: RadarSector;
  label: string;
  plain: string;
}

/** Clockwise from the top. Each gets an equal slice. */
export const SECTORS: readonly SectorInfo[] = [
  { id: 'inside', label: 'Inside TLE', plain: 'Repeat work in TLE departments (TDRF, JIRA, Mochi).' },
  { id: 'apps', label: 'Our apps', plain: 'Where learners, counsellors and employers drop off in Digivarsity, CRM, UMS and LMS.' },
  { id: 'rules', label: 'Rules & tenders', plain: 'Regulators, government schemes and tenders.' },
  { id: 'employers', label: 'Employers', plain: 'Who is hiring, which skills are short, who wants to train staff.' },
  { id: 'universities', label: 'Universities', plain: 'Newly approved online programmes, apprenticeship degrees, demand nobody serves.' },
  { id: 'rivals', label: 'Rivals & group', plain: 'Competitors’ launches, learner reviews, and what the PW group needs.' },
];

export interface WatchInfo {
  id: WatchId;
  name: string;
  sector: RadarSector;
  reads: string;
  asks: string;
  cadence: string;
}

export const WATCHES: Readonly<Record<WatchId, WatchInfo>> = {
  M1: { id: 'M1', name: 'Demand watch', sector: 'employers', reads: 'UMS employer jobs, public job boards, GCC hiring reports', asks: 'Which roles and cities are employers hiring for, and which skills are short?', cadence: 'Monthly' },
  M2: { id: 'M2', name: 'Policy watch', sector: 'rules', reads: 'UGC, Ministry of Education and PIB, MSDE, AICTE, state higher-education departments, the VBSA Bill tracker', asks: 'Which rule or notice opens, closes or changes a programme window?', cadence: 'Daily' },
  M3: { id: 'M3', name: 'Competitor watch', sector: 'rivals', reads: 'Competitors’ programme pages, fees, press releases, job posts and AI features', asks: 'What did others launch, at what fee, and what are they hiring for?', cadence: 'Weekly' },
  M4: { id: 'M4', name: 'Tender watch', sector: 'rules', reads: 'GeM, NSDC, state skill missions, EdCIL, CPPP', asks: 'Which tenders or schemes fit us, by when, and are we eligible?', cadence: 'Daily' },
  M5: { id: 'M5', name: 'Employer watch', sector: 'employers', reads: 'Digivarsity employer enquiries, company and GCC announcements', asks: 'Which employers are expanding or asking to train staff?', cadence: 'Weekly' },
  M6: { id: 'M6', name: 'University watch', sector: 'universities', reads: 'UGC lists of institutions allowed online and ODL programmes, AEDP notices, NAAC results', asks: 'Which universities are newly allowed online programmes, starting AEDP, or changing grade?', cadence: 'Monthly' },
  M7: { id: 'M7', name: 'Learner voice', sector: 'rivals', reads: 'Public reviews and forums about online degrees and competitors (themes only)', asks: 'What do learners complain about elsewhere that we could do better?', cadence: 'Monthly' },
  M8: { id: 'M8', name: 'Group watch', sector: 'rivals', reads: 'PW’s public filings and PW Digital University notices', asks: 'What will the PW group need from TLE, and when?', cadence: 'Weekly' },
  M9: { id: 'M9', name: 'Unmet demand', sector: 'universities', reads: 'Our chatbot gaps (Q4) and Notify Me (Q5) set against outside search and job demand', asks: 'What do people ask for that no programme on our list meets?', cadence: 'Monthly' },
};

export const WATCH_IDS: readonly WatchId[] = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9'];

/** opportunity: new work or customers. threat: a move that could cost us learners. watch: worth knowing, no action yet. */
export type SignalTone = 'opportunity' | 'threat' | 'watch';

/** One thing a market scout saw outside, with its public source. */
export interface MarketSignal {
  id: string;
  watch: WatchId;
  tone: SignalTone;
  /** When it was published, for people, eg "29 Oct 2026". */
  on: string;
  /** The same date in ms, for sorting. */
  at: number;
  headline: string;
  /** What it means for TLE, in one sentence. */
  means: string;
  sourceName: string;
  sourceUrl: string;
  /** The Radar idea it feeds, if a person has turned it into one. */
  ideaId?: string;
  /** It closed before anyone was watching: a lesson, not a lead. */
  missed?: boolean;
  /** Set when an agent found it in the news (live Radar), eg "News Scout". */
  foundBy?: string;
}

export function sectorOf(o: Opportunity): RadarSector {
  if (o.scout === 'inside') return 'inside';
  if (o.scout === 'product') return 'apps';
  const first = o.watches?.[0];
  return first ? WATCHES[first].sector : 'rivals';
}

export function sectorOfSignal(s: MarketSignal): RadarSector {
  return WATCHES[s.watch].sector;
}

/** A window closing within this many days goes to the board's fast lane (bid or no-bid in 3 working days). */
export const FAST_LANE_DAYS = 21;

export interface WindowStatus {
  /** IST calendar days left; 0 means it closes today; negative means it has closed. */
  daysLeft: number;
  passed: boolean;
  fastLane: boolean;
}

/** A window stays open for the whole of its closing day (IST). A broken date gives no window. */
export function windowStatus(closes: number, now: number): WindowStatus | null {
  if (!Number.isFinite(closes) || !Number.isFinite(now)) return null;
  const daysLeft = Math.round((istDayStart(closes) - istDayStart(now)) / DAY);
  const passed = daysLeft < 0;
  return { daysLeft, passed, fastLane: !passed && daysLeft <= FAST_LANE_DAYS };
}

/** Outside links are shown only when they are plain https. */
export function isSafeSourceUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}
