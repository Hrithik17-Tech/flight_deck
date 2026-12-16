import type { ConfidenceBasis, RiskLevel, ScoreInputs } from '../../../domain/opportunity';
import type { NewIdeaInput, NewSignalInput } from '../../../integrations/radarApi';

/**
 * The live Radar's forms: typed text in, a checked request out, or the first plain problem. The
 * server checks the same again. Pure.
 */

export type FormResult<T> = { ok: true; value: T } | { ok: false; problem: string };

export interface ScoreFields {
  extraEnrolmentsPerMonth: string;
  hoursSavedPerMonth: string;
  confidence: ConfidenceBasis;
  risk: RiskLevel;
  buildPeopleDays: string;
  runCostPerYear: string;
  weeksToProof: string;
}

export function scoreFieldsOf(s: ScoreInputs): ScoreFields {
  return {
    extraEnrolmentsPerMonth: String(s.extraEnrolmentsPerMonth),
    hoursSavedPerMonth: String(s.hoursSavedPerMonth),
    confidence: s.confidence,
    risk: s.risk,
    buildPeopleDays: String(s.buildPeopleDays),
    runCostPerYear: String(s.runCostPerYear),
    weeksToProof: String(s.weeksToProof),
  };
}

const WHOLE = /^\d+$/;

function whole(label: string, raw: string, min: number, max: number): FormResult<number> {
  const t = raw.replace(/[,\s]/g, '');
  if (!WHOLE.test(t)) return { ok: false, problem: `${label}: use a whole number.` };
  const n = Number(t);
  if (n < min || n > max) return { ok: false, problem: `${label}: between ${min.toLocaleString('en-IN')} and ${max.toLocaleString('en-IN')}.` };
  return { ok: true, value: n };
}

export function readScore(f: ScoreFields): FormResult<ScoreInputs> {
  const checks = [
    whole('Extra enrolments a month', f.extraEnrolmentsPerMonth, 0, 100_000),
    whole('Staff hours saved a month', f.hoursSavedPerMonth, 0, 100_000),
    whole('Build people-days', f.buildPeopleDays, 0, 10_000),
    whole('Run cost a year', f.runCostPerYear, 0, 1_000_000_000),
    whole('Weeks to first proof', f.weeksToProof, 1, 104),
  ] as const;
  const bad = checks.find((c) => !c.ok);
  if (bad && !bad.ok) return bad;
  const [e, h, b, r, w] = checks.map((c) => (c.ok ? c.value : 0)) as [number, number, number, number, number];
  return { ok: true, value: { extraEnrolmentsPerMonth: e, hoursSavedPerMonth: h, confidence: f.confidence, risk: f.risk, buildPeopleDays: b, runCostPerYear: r, weeksToProof: w } };
}

export interface IdeaFields {
  title: string;
  plain: string;
  kind: NewIdeaInput['kind'];
  scout: NewIdeaInput['scout'];
  watches: readonly string[];
  source: string;
  needsOutsideDecision: string;
  needsFinanceLine: string;
  windowCloses: string;
}

export const EMPTY_IDEA: IdeaFields = { title: '', plain: '', kind: 'leak', scout: 'product', watches: [], source: '', needsOutsideDecision: '', needsFinanceLine: '', windowCloses: '' };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function readIdea(f: IdeaFields): FormResult<NewIdeaInput> {
  const title = f.title.trim();
  if (!title) return { ok: false, problem: 'Give the card a title.' };
  if (title.length > 120) return { ok: false, problem: 'Keep the title under 120 characters.' };
  if (f.plain.trim().length > 400) return { ok: false, problem: 'Keep the plain sentence under 400 characters.' };
  if (f.windowCloses && !DAY.test(f.windowCloses)) return { ok: false, problem: 'Pick the closing date from the calendar.' };
  const opt = (v: string) => v.trim() || undefined;
  const source = f.source.trim();
  return {
    ok: true,
    value: {
      title,
      plain: f.plain.trim(),
      kind: f.kind,
      scout: f.scout,
      watches: [...f.watches],
      otherSources: source ? [source.slice(0, 60)] : [],
      ...(opt(f.needsOutsideDecision) ? { needsOutsideDecision: opt(f.needsOutsideDecision) } : {}),
      ...(opt(f.needsFinanceLine) ? { needsFinanceLine: opt(f.needsFinanceLine) } : {}),
      ...(f.windowCloses ? { windowCloses: f.windowCloses } : {}),
    },
  };
}

export interface SignalFields {
  watch: string;
  tone: NewSignalInput['tone'];
  headline: string;
  means: string;
  sourceName: string;
  sourceUrl: string;
  publishedOn: string;
  ideaId: string;
}

export const emptySignal = (today: string): SignalFields => ({ watch: 'M2', tone: 'opportunity', headline: '', means: '', sourceName: '', sourceUrl: '', publishedOn: today, ideaId: '' });

function isPlainHttps(s: string): boolean {
  try {
    const u = new URL(s);
    return s.startsWith('https://') && u.protocol === 'https:' && !u.username && !u.password;
  } catch {
    return false;
  }
}

export function readSignal(f: SignalFields): FormResult<NewSignalInput> {
  const headline = f.headline.trim();
  const means = f.means.trim();
  const sourceName = f.sourceName.trim();
  const sourceUrl = f.sourceUrl.trim();
  if (!headline) return { ok: false, problem: 'Give the headline, as the source says it.' };
  if (!means) return { ok: false, problem: 'Say in one sentence what it means for TLE.' };
  if (!sourceName) return { ok: false, problem: 'Name the source, eg UGC or Business Standard.' };
  if (!isPlainHttps(sourceUrl)) return { ok: false, problem: 'The link must be a plain https:// address.' };
  if (!DAY.test(f.publishedOn)) return { ok: false, problem: 'Pick the date it was published.' };
  if (headline.length > 200 || means.length > 400 || sourceName.length > 80 || sourceUrl.length > 500) return { ok: false, problem: 'One of the fields is too long.' };
  return {
    ok: true,
    value: { watch: f.watch, tone: f.tone, headline, means, sourceName, sourceUrl, publishedOn: f.publishedOn, ...(f.ideaId ? { ideaId: f.ideaId } : {}) },
  };
}
