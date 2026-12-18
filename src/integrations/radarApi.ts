import { z } from 'zod';
import type { MarketSignal } from '../domain/market';
import type { ConfidenceBasis, Opportunity, OpportunityKind, OpportunityStage, RiskLevel, ScoreInputs, ScoutId } from '../domain/opportunity';
import { apiCall, type ApiResult } from './api';

/**
 * The live Opportunity Radar's data on FlightDeck's server (flight_deck_backend, super admin only):
 * idea cards, outside signals, and every agent and project memory run. Every answer is checked here
 * before the page uses it; anything that does not fit is dropped or turned into a plain reason.
 */

/** A card from the server: the Radar's Opportunity, plus whether its numbers are still samples and its version. */
export interface LiveIdea extends Opportunity {
  sample: boolean;
  version: number;
  /** person: added by hand. agent: built by the Card Builder. */
  origin: 'person' | 'agent';
}

export type RunJob = 'memory' | 'size' | 'propose' | 'lesson' | 'scan' | 'build_outside' | 'build_inside' | 'find_signals';
export type IdeaJob = 'memory' | 'size' | 'propose' | 'lesson';
export type AutomationId = 'news_signals' | 'outside_cards' | 'inside_cards';

/** What a card-building run made (or, for a test, would make) and what it skipped. */
export interface RunResult {
  cards: { id?: string; title: string; kind: string }[];
  skipped: { title: string; reason: string }[];
  /** For the news automation: the outside signals it found (or, in a test, would save). */
  signals?: { id?: string; headline: string; watch: string; tone: string }[];
  note?: string;
}

export interface RunMemoryUsed {
  used: true;
  text: string;
  verdict?: string;
  confidence?: 'checked' | 'unconfirmed';
  commit?: string;
  current?: boolean;
  projects: { project: string; verdict?: string; confidence?: string; current?: boolean }[];
  failed: { project: string; reason: string }[];
}
export type RunMemory = RunMemoryUsed | { used: false; reason: string };

export interface LiveRun {
  id: string;
  ideaId: string | null;
  job: RunJob;
  agent: string | null;
  status: 'ok' | 'error';
  reply?: string;
  error?: string;
  memory?: RunMemory;
  prompt?: string;
  task?: string;
  durationMs?: number;
  by?: string;
  automation?: AutomationId;
  dry?: boolean;
  result?: RunResult;
  /** The business context the agent was given, if any. */
  context?: { sources: { id: string; title: string; topic: string }[]; chars: number };
  at: number;
}

export interface LiveAutomation {
  id: AutomationId;
  enabled: boolean;
  testedAt?: number;
  maxCardsPerRun: number;
  realRunsToday: number;
  testsToday: number;
  maxRealRunsPerDay: number;
  maxTestsPerDay: number;
  lastRun?: LiveRun;
}

export interface AutomationsView {
  automations: LiveAutomation[];
  schedule: { configured: boolean; when: string };
}

export interface IdeaEvent {
  id: string;
  action: 'created' | 'scored' | 'moved' | 'parked' | 'unparked';
  fromStage?: OpportunityStage;
  toStage?: OpportunityStage;
  by?: string;
  at: number;
}

export interface LiveBoard {
  ideas: LiveIdea[];
  signals: MarketSignal[];
  runs: LiveRun[];
}

export interface CaseFile {
  idea: LiveIdea;
  events: IdeaEvent[];
  runs: LiveRun[];
}

export interface NewIdeaInput {
  title: string;
  plain: string;
  kind: OpportunityKind;
  scout: ScoutId;
  watches: string[];
  otherSources: string[];
  needsOutsideDecision?: string;
  needsFinanceLine?: string;
  /** YYYY-MM-DD. */
  windowCloses?: string;
}

export interface NewSignalInput {
  watch: string;
  tone: MarketSignal['tone'];
  headline: string;
  means: string;
  sourceName: string;
  sourceUrl: string;
  /** YYYY-MM-DD. */
  publishedOn: string;
  ideaId?: string;
}

// ---------------------------------------------------------------- answers, checked

const STAGES = ['spotted', 'scored', 'board_pick', 'building', 'testing', 'scaled', 'killed'] as const;
const time = z.string().refine((s) => !Number.isNaN(Date.parse(s))).transform((s) => Date.parse(s));
const stage = z.enum(STAGES);
const signalId = z.string().regex(/^Q[1-9]$/);
const watchId = z.string().regex(/^M[1-9]$/);

const IdeaSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  plain: z.string(),
  kind: z.enum(['leak', 'gap', 'bet', 'threat']),
  scout: z.enum(['inside', 'product', 'market']),
  stage,
  parked: z.boolean(),
  signals: z.array(z.string()).transform((a) => a.filter((s) => signalId.safeParse(s).success) as Opportunity['signals'][number][]),
  watches: z.array(z.string()).transform((a) => a.filter((s) => watchId.safeParse(s).success) as NonNullable<Opportunity['watches']>[number][]),
  otherSources: z.array(z.string()),
  needsOutsideDecision: z.string().optional(),
  needsFinanceLine: z.string().optional(),
  windowCloses: time.optional(),
  extraEnrolmentsPerMonth: z.number(),
  hoursSavedPerMonth: z.number(),
  confidence: z.enum(['measured', 'estimated', 'hunch']),
  risk: z.enum(['low', 'medium', 'high']),
  buildPeopleDays: z.number(),
  runCostPerYear: z.number(),
  weeksToProof: z.number(),
  sample: z.boolean(),
  version: z.number().int(),
  origin: z.enum(['person', 'agent']).default('person'),
});

const SignalSchema = z.object({
  id: z.string(),
  watch: watchId,
  tone: z.enum(['opportunity', 'threat', 'watch']),
  headline: z.string(),
  means: z.string(),
  sourceName: z.string(),
  sourceUrl: z.string(),
  onLabel: z.string(),
  publishedAt: time,
  ideaId: z.string().optional(),
  missed: z.boolean(),
  origin: z.enum(['person', 'agent']).default('person'),
});

const MemorySchema = z.union([
  z.object({
    used: z.literal(true),
    text: z.string(),
    verdict: z.string().optional(),
    confidence: z.enum(['checked', 'unconfirmed']).optional(),
    commit: z.string().optional(),
    current: z.boolean().optional(),
    projects: z.array(z.object({ project: z.string(), verdict: z.string().optional(), confidence: z.string().optional(), current: z.boolean().optional() })).default([]),
    failed: z.array(z.object({ project: z.string(), reason: z.string() })).default([]),
  }),
  z.object({ used: z.literal(false), reason: z.string() }),
]);

const RunSchema = z.object({
  id: z.string(),
  ideaId: z.string().nullable(),
  job: z.enum(['memory', 'size', 'propose', 'lesson', 'scan', 'build_outside', 'build_inside', 'find_signals']),
  agent: z.string().nullable(),
  status: z.enum(['ok', 'error']),
  reply: z.string().optional(),
  error: z.string().optional(),
  memory: MemorySchema.optional(),
  prompt: z.string().optional(),
  task: z.string().optional(),
  durationMs: z.number().optional(),
  by: z.string().optional(),
  automation: z.enum(['news_signals', 'outside_cards', 'inside_cards']).optional(),
  dry: z.boolean().optional(),
  result: z
    .object({
      cards: z.array(z.object({ id: z.string().optional(), title: z.string(), kind: z.string() })).default([]),
      skipped: z.array(z.object({ title: z.string(), reason: z.string() })).default([]),
      signals: z.array(z.object({ id: z.string().optional(), headline: z.string(), watch: z.string(), tone: z.string() })).optional(),
      note: z.string().optional(),
    })
    .optional(),
  context: z.object({ sources: z.array(z.object({ id: z.string(), title: z.string(), topic: z.string() })).default([]), chars: z.number().default(0) }).optional(),
  at: time,
});

const AutomationSchema = z.object({
  id: z.enum(['news_signals', 'outside_cards', 'inside_cards']),
  enabled: z.boolean(),
  testedAt: time.optional(),
  maxCardsPerRun: z.number(),
  realRunsToday: z.number(),
  testsToday: z.number(),
  maxRealRunsPerDay: z.number(),
  maxTestsPerDay: z.number(),
  lastRun: z.unknown().optional(),
});

const EventSchema = z.object({
  id: z.string(),
  action: z.enum(['created', 'scored', 'moved', 'parked', 'unparked']),
  fromStage: stage.optional(),
  toStage: stage.optional(),
  by: z.string().optional(),
  at: time,
});

type IdeaWire = z.infer<typeof IdeaSchema>;
type SignalWire = z.infer<typeof SignalSchema>;

/** Optional fields stay absent rather than undefined, as the domain types expect. */
export function toLiveIdea(w: IdeaWire): LiveIdea {
  const { needsOutsideDecision, needsFinanceLine, windowCloses, ...rest } = w;
  return {
    ...rest,
    ...(needsOutsideDecision ? { needsOutsideDecision } : {}),
    ...(needsFinanceLine ? { needsFinanceLine } : {}),
    ...(windowCloses !== undefined ? { windowCloses } : {}),
  };
}

export function toMarketSignal(w: SignalWire): MarketSignal {
  return {
    id: w.id,
    watch: w.watch as MarketSignal['watch'],
    tone: w.tone,
    on: w.onLabel,
    at: w.publishedAt,
    headline: w.headline,
    means: w.means,
    sourceName: w.sourceName,
    sourceUrl: w.sourceUrl,
    ...(w.ideaId ? { ideaId: w.ideaId } : {}),
    ...(w.missed ? { missed: true } : {}),
    ...(w.origin === 'agent' ? { foundBy: 'News Scout' } : {}),
  };
}

/** Each item checked on its own, so one bad row never hides the rest. */
function each<S extends z.ZodTypeAny, T>(schema: S, list: unknown, map: (v: z.infer<S>) => T): T[] {
  return (Array.isArray(list) ? list : []).flatMap((v) => {
    const r = schema.safeParse(v);
    return r.success ? [map(r.data)] : [];
  });
}

const toRun = (r: z.infer<typeof RunSchema>): LiveRun => r as LiveRun;

export function readBoard(data: unknown): LiveBoard {
  const d = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  return { ideas: each(IdeaSchema, d.ideas, toLiveIdea), signals: each(SignalSchema, d.signals, toMarketSignal), runs: each(RunSchema, d.runs, toRun) };
}

const BAD_ANSWER = 'FlightDeck’s server answered, but not in a way this page understands. Reload the page.';

function one<T>(r: ApiResult<unknown>, key: string, schema: z.ZodTypeAny, map: (v: never) => T): ApiResult<T> {
  if (!r.ok) return r;
  const parsed = schema.safeParse((r.data as Record<string, unknown> | null)?.[key]);
  return parsed.success ? { ok: true, data: map(parsed.data as never) } : { ok: false, status: 200, code: 'bad_answer', message: BAD_ANSWER };
}

// ---------------------------------------------------------------- calls

/** Agent runs wait for project memory (up to 45 s) and the agent (up to 60 s). */
const RUN_TIMEOUT_MS = 120_000;

export async function loadBoard(signal?: AbortSignal): Promise<ApiResult<LiveBoard>> {
  const r = await apiCall<unknown>('/api/radar/board', signal ? { signal } : {});
  return r.ok ? { ok: true, data: readBoard(r.data) } : r;
}

export async function loadCaseFile(id: string): Promise<ApiResult<CaseFile>> {
  const r = await apiCall<unknown>(`/api/radar/ideas/${encodeURIComponent(id)}/history`);
  if (!r.ok) return r;
  const d = (r.data ?? {}) as Record<string, unknown>;
  const idea = IdeaSchema.safeParse(d.idea);
  if (!idea.success) return { ok: false, status: 200, code: 'bad_answer', message: BAD_ANSWER };
  return { ok: true, data: { idea: toLiveIdea(idea.data), events: each(EventSchema, d.events, (e) => e as IdeaEvent), runs: each(RunSchema, d.runs, toRun) } };
}

const ideaCall = (path: string, body: unknown) => apiCall<unknown>(path, { method: 'POST', body });

export async function createIdea(input: NewIdeaInput): Promise<ApiResult<LiveIdea>> {
  return one(await ideaCall('/api/radar/ideas', input), 'idea', IdeaSchema, toLiveIdea);
}

export async function moveIdea(idea: LiveIdea, to: OpportunityStage): Promise<ApiResult<LiveIdea>> {
  return one(await ideaCall(`/api/radar/ideas/${encodeURIComponent(idea.id)}/move`, { to, version: idea.version }), 'idea', IdeaSchema, toLiveIdea);
}

export async function parkIdea(idea: LiveIdea, parked: boolean): Promise<ApiResult<LiveIdea>> {
  return one(await ideaCall(`/api/radar/ideas/${encodeURIComponent(idea.id)}/park`, { parked, version: idea.version }), 'idea', IdeaSchema, toLiveIdea);
}

export async function scoreIdea(idea: LiveIdea, score: ScoreInputs): Promise<ApiResult<LiveIdea>> {
  return one(await ideaCall(`/api/radar/ideas/${encodeURIComponent(idea.id)}/score`, { ...score, version: idea.version }), 'idea', IdeaSchema, toLiveIdea);
}

export async function runJob(ideaId: string, job: IdeaJob): Promise<ApiResult<LiveRun>> {
  const r = await apiCall<unknown>(`/api/radar/ideas/${encodeURIComponent(ideaId)}/run`, { method: 'POST', body: { job }, timeoutMs: RUN_TIMEOUT_MS });
  return one(r, 'run', RunSchema, toRun);
}

export async function runScan(): Promise<ApiResult<LiveRun>> {
  return one(await apiCall<unknown>('/api/radar/scan', { method: 'POST', body: {}, timeoutMs: RUN_TIMEOUT_MS }), 'run', RunSchema, toRun);
}

export async function deleteIdea(idea: LiveIdea): Promise<ApiResult<{ deleted: string }>> {
  const r = await ideaCall(`/api/radar/ideas/${encodeURIComponent(idea.id)}/delete`, { version: idea.version });
  return one(r, 'deleted', z.string(), (deleted: string) => ({ deleted }));
}

/** The automations and the schedule, checked; a bad last run is dropped, not the automation. */
export function readAutomations(data: unknown): AutomationsView {
  const d = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const s = (typeof d.schedule === 'object' && d.schedule !== null ? d.schedule : {}) as Record<string, unknown>;
  const automations = each(AutomationSchema, d.automations, (a): LiveAutomation => {
    const { lastRun, testedAt, ...rest } = a;
    const run = RunSchema.safeParse(lastRun);
    return { ...rest, ...(testedAt !== undefined ? { testedAt } : {}), ...(run.success ? { lastRun: toRun(run.data) } : {}) };
  });
  return { automations, schedule: { configured: s.configured === true, when: typeof s.when === 'string' ? s.when : 'once a day' } };
}

export async function loadAutomations(): Promise<ApiResult<AutomationsView>> {
  const r = await apiCall<unknown>('/api/radar/automations');
  return r.ok ? { ok: true, data: readAutomations(r.data) } : r;
}

/** Test (dry) or run an automation: the Card Builder can take a minute, after project memory for inside. */
export async function pressAutomation(id: AutomationId, dry: boolean): Promise<ApiResult<LiveRun>> {
  const r = await apiCall<unknown>(`/api/radar/automations/${id}/${dry ? 'test' : 'run'}`, { method: 'POST', body: {}, timeoutMs: RUN_TIMEOUT_MS });
  return one(r, 'run', RunSchema, toRun);
}

export async function switchAutomation(id: AutomationId, on: boolean): Promise<ApiResult<AutomationsView>> {
  const r = await apiCall<unknown>(`/api/radar/automations/${id}/switch`, { method: 'POST', body: { on } });
  return r.ok ? { ok: true, data: readAutomations(r.data) } : r;
}

export async function addSignal(input: NewSignalInput): Promise<ApiResult<MarketSignal>> {
  return one(await ideaCall('/api/radar/signals', input), 'signal', SignalSchema, toMarketSignal);
}

export interface MemoryProject {
  project: string;
  ok: boolean;
  current?: boolean;
  commit?: string;
  lastSuccess?: string;
  reason?: string;
}

const ProjectSchema = z.object({
  project: z.string(),
  ok: z.boolean(),
  current: z.boolean().optional(),
  commit: z.string().optional(),
  lastSuccess: z.string().optional(),
  reason: z.string().optional(),
});

/** How fresh each project in the team's project memory is (no AI). */
export async function memoryStatus(): Promise<ApiResult<MemoryProject[]>> {
  const r = await apiCall<unknown>('/api/radar/memory/status', { timeoutMs: 30_000 });
  if (!r.ok) return r;
  return { ok: true, data: each(ProjectSchema, (r.data as Record<string, unknown> | null)?.projects, (p) => p as MemoryProject) };
}

/** Kept here so pages never build score bodies by hand. */
export function scoreInputsOf(i: ScoreInputs): ScoreInputs {
  return {
    extraEnrolmentsPerMonth: i.extraEnrolmentsPerMonth,
    hoursSavedPerMonth: i.hoursSavedPerMonth,
    confidence: i.confidence as ConfidenceBasis,
    risk: i.risk as RiskLevel,
    buildPeopleDays: i.buildPeopleDays,
    runCostPerYear: i.runCostPerYear,
    weeksToProof: i.weeksToProof,
  };
}
