import { z } from 'zod';
import { apiCall, type ApiResult } from './api';

/**
 * The live Architecture Agent through FlightDeck's server (flight_deck_backend, /api/architecture).
 * The agent is the team's own app; its key stays on the server. A start, a set of answers or a
 * revision comes back at once (202) and the page polls the run while the agent works. Every answer is
 * checked here before the page uses it.
 */

export const ARCH_STATUSES = ['starting', 'working', 'awaiting_input', 'completed', 'failed'] as const;
export type ArchStatus = (typeof ARCH_STATUSES)[number];
export const DECISIONS = ['approved', 'changes_requested', 'rejected'] as const;
export type ArchDecision = (typeof DECISIONS)[number];

const Summary = z.object({
  id: z.string(),
  title: z.string(),
  requestRef: z.string().nullable(),
  status: z.enum(ARCH_STATUSES),
  docVersion: z.number(),
  decision: z.enum(DECISIONS).nullable(),
  startedBy: z.object({ id: z.number().nullable(), name: z.string() }),
  error: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ArchRunSummary = z.infer<typeof Summary>;

const Option = z.object({ label: z.string(), description: z.string(), recommended: z.boolean() });
const Question = z.object({ id: z.string(), header: z.string(), question: z.string(), multiSelect: z.boolean(), options: z.array(Option) });
const Round = z.object({ title: z.string(), kind: z.enum(['interview', 'readback']), questions: z.array(Question) });
export type ArchQuestion = z.infer<typeof Question>;
export type ArchRound = z.infer<typeof Round>;

const Answer = z.object({ id: z.string(), selected: z.array(z.string()), other: z.string().optional() });
const Approval = z.object({
  decision: z.enum(DECISIONS),
  decidedBy: z.string(),
  role: z.string().optional(),
  comment: z.string().optional(),
  at: z.string().optional(),
  documentVersion: z.number().optional(),
});
export type ArchApprovalView = z.infer<typeof Approval>;

const Event = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('questions'), round: Round }),
  z.object({ type: z.literal('answers'), answers: z.array(Answer) }),
  z.object({ type: z.literal('user'), text: z.string() }),
  z.object({ type: z.literal('document'), version: z.number(), filename: z.string() }),
  Approval.extend({ type: z.literal('approval') }),
  z.object({ type: z.literal('error'), text: z.string() }),
]);
export type ArchEvent = z.infer<typeof Event>;

const Doc = z.object({
  filename: z.string(),
  markdown: z.string(),
  version: z.number(),
  compliance: z.object({ met: z.number(), exception: z.number(), total: z.number() }).optional(),
  keyDecisions: z.array(z.string()),
  openQuestions: z.array(z.string()),
});
export type ArchDocument = z.infer<typeof Doc>;

const Session = z.object({
  status: z.enum(['in_progress', 'awaiting_input', 'completed', 'failed']),
  waitingForAnswers: z.boolean(),
  events: z.array(Event),
  openRound: Round.optional(),
  document: Doc.optional(),
  approval: Approval.optional(),
  usage: z.object({ inputTokens: z.number(), outputTokens: z.number(), costUsd: z.number().optional() }).optional(),
  updatedAt: z.string().optional(),
});
export type ArchSession = z.infer<typeof Session>;

const ListSchema = z.object({ configured: z.boolean(), runs: z.array(Summary), startsLeftToday: z.number(), canDecide: z.boolean() });
export type ArchList = z.infer<typeof ListSchema>;

const RunSchema = z.object({
  run: Summary,
  session: Session.nullable(),
  sessionProblem: z.string().optional(),
  can: z.object({ answer: z.boolean(), revise: z.boolean(), retry: z.boolean(), decide: z.boolean(), decideWhy: z.string().optional() }),
});
export type ArchRunView = z.infer<typeof RunSchema>;

const StartedSchema = z.object({ run: Summary, masked: z.number().optional() });
const DecidedSchema = z.object({ decision: z.enum(DECISIONS), revising: z.boolean() });

const BAD_ANSWER = 'FlightDeck’s server answered in a way this page does not understand. Reload the page.';

function checked<T>(r: ApiResult<unknown>, schema: z.ZodType<T>): ApiResult<T> {
  if (!r.ok) return r;
  const parsed = schema.safeParse(r.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, status: 200, code: 'bad_answer', message: BAD_ANSWER };
}

const runPath = (id: string): string => `/api/architecture/runs/${encodeURIComponent(id)}`;

export interface NewDesignInput {
  title: string;
  requestRef?: string;
  build: string;
  existing: { name: string; description: string }[];
  constraints: string[];
}

export interface GivenAnswer {
  id: string;
  selected: string[];
  other?: string;
}

export const listRuns = async (): Promise<ApiResult<ArchList>> => checked(await apiCall('/api/architecture/runs', { timeoutMs: 30_000 }), ListSchema);

export const loadRun = async (id: string): Promise<ApiResult<ArchRunView>> => checked(await apiCall(runPath(id), { timeoutMs: 30_000 }), RunSchema);

export const startRun = async (input: NewDesignInput): Promise<ApiResult<z.infer<typeof StartedSchema>>> =>
  checked(await apiCall('/api/architecture/runs', { method: 'POST', body: input }), StartedSchema);

export const sendAnswers = async (id: string, answers: GivenAnswer[]): Promise<ApiResult<unknown>> =>
  apiCall(`${runPath(id)}/answers`, { method: 'POST', body: { answers } });

export const askRevision = async (id: string, text: string): Promise<ApiResult<unknown>> => apiCall(`${runPath(id)}/revise`, { method: 'POST', body: { text } });

export const retryRun = async (id: string): Promise<ApiResult<unknown>> => apiCall(`${runPath(id)}/retry`, { method: 'POST', body: {} });

/** The decision names the version the tech lead read; the server refuses it (409 newer_version) if the agent has written a newer one. */
export const decide = async (id: string, decision: ArchDecision, comment: string, docVersion: number): Promise<ApiResult<z.infer<typeof DecidedSchema>>> =>
  checked(await apiCall(`${runPath(id)}/decision`, { method: 'POST', body: { decision, comment, docVersion } }), DecidedSchema);
