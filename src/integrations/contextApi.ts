import { z } from 'zod';
import { apiCall, type ApiResult } from './api';

/**
 * Business context for the Radar's agents, on FlightDeck's server (super admin only): notes and
 * uploaded files from subject experts, kept as text. Every answer is checked before the page uses it.
 */

export const CONTEXT_TOPICS = ['business', 'offer', 'customers', 'process', 'goals', 'numbers', 'rules', 'words', 'other'] as const;
export type ContextTopic = (typeof CONTEXT_TOPICS)[number];

export interface ContextSource {
  id: string;
  kind: 'note' | 'file';
  title: string;
  topic: ContextTopic;
  pinned: boolean;
  fileName?: string;
  fileType?: string;
  sizeBytes?: number;
  textChars: number;
  chunks: number;
  truncated: boolean;
  masked: number;
  version: number;
  by?: string;
  updatedAt: number;
}

export interface ContextView {
  sources: ContextSource[];
  totals: { sources: number; chars: number; byTopic: Partial<Record<ContextTopic, number>> };
  limits: { maxFileMb: number; maxFiles: number; types: string[] };
}

export interface ContextPreview {
  text: string | null;
  sources: { id: string; title: string; topic: ContextTopic }[];
  chars: number;
}

export interface UploadResult {
  added: ContextSource[];
  failed: { fileName: string; reason: string }[];
}

const topic = z.enum(CONTEXT_TOPICS);
const time = z.string().refine((s) => !Number.isNaN(Date.parse(s))).transform((s) => Date.parse(s));

const SourceSchema = z.object({
  id: z.string(),
  kind: z.enum(['note', 'file']),
  title: z.string(),
  topic,
  pinned: z.boolean(),
  fileName: z.string().optional(),
  fileType: z.string().optional(),
  sizeBytes: z.number().optional(),
  textChars: z.number(),
  chunks: z.number(),
  truncated: z.boolean(),
  masked: z.number(),
  version: z.number().int(),
  by: z.string().optional(),
  updatedAt: time,
});

const toSource = (s: z.infer<typeof SourceSchema>): ContextSource => s as ContextSource;

function list<S extends z.ZodTypeAny, T>(schema: S, v: unknown, map: (x: z.infer<S>) => T): T[] {
  return (Array.isArray(v) ? v : []).flatMap((x) => {
    const r = schema.safeParse(x);
    return r.success ? [map(r.data)] : [];
  });
}

const DEFAULT_LIMITS = { maxFileMb: 10, maxFiles: 8, types: ['pdf', 'docx', 'pptx', 'xlsx', 'csv', 'txt', 'md', 'json', 'html'] };

export function readContext(data: unknown): ContextView {
  const d = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const t = (typeof d.totals === 'object' && d.totals !== null ? d.totals : {}) as Record<string, unknown>;
  const l = z.object({ maxFileMb: z.number(), maxFiles: z.number(), types: z.array(z.string()) }).safeParse(d.limits);
  const byTopic = Object.fromEntries(Object.entries((typeof t.byTopic === 'object' && t.byTopic !== null ? t.byTopic : {}) as Record<string, unknown>).filter(([k, v]) => topic.safeParse(k).success && typeof v === 'number'));
  return {
    sources: list(SourceSchema, d.sources, toSource),
    totals: { sources: typeof t.sources === 'number' ? t.sources : 0, chars: typeof t.chars === 'number' ? t.chars : 0, byTopic },
    limits: l.success ? l.data : DEFAULT_LIMITS,
  };
}

const BAD = 'FlightDeck’s server answered, but not in a way this page understands. Reload the page.';
const bad = <T,>(): ApiResult<T> => ({ ok: false, status: 200, code: 'bad_answer', message: BAD });

export async function loadContext(): Promise<ApiResult<ContextView>> {
  const r = await apiCall<unknown>('/api/radar/context');
  return r.ok ? { ok: true, data: readContext(r.data) } : r;
}

export interface NoteInput {
  title: string;
  topic: ContextTopic;
  text: string;
  pinned: boolean;
}

export async function addNote(input: NoteInput): Promise<ApiResult<ContextSource>> {
  const r = await apiCall<{ source?: unknown }>('/api/radar/context/notes', { method: 'POST', body: input });
  if (!r.ok) return r;
  const s = SourceSchema.safeParse(r.data?.source);
  return s.success ? { ok: true, data: toSource(s.data) } : bad();
}

/** Files are read on the server; a big PDF can take a little while. */
const UPLOAD_TIMEOUT_MS = 180_000;

export async function uploadFiles(files: readonly File[], topicOf: ContextTopic, pinned: boolean): Promise<ApiResult<UploadResult>> {
  const form = new FormData();
  form.append('topic', topicOf);
  form.append('pinned', String(pinned));
  for (const f of files) form.append('files', f, f.name);
  const r = await apiCall<{ added?: unknown; failed?: unknown }>('/api/radar/context/files', { method: 'POST', form, timeoutMs: UPLOAD_TIMEOUT_MS });
  if (!r.ok) return r;
  const failed = list(z.object({ fileName: z.string(), reason: z.string() }), r.data?.failed, (f) => f);
  return { ok: true, data: { added: list(SourceSchema, r.data?.added, toSource), failed } };
}

export async function loadSourceText(id: string): Promise<ApiResult<{ source: ContextSource; text: string; cut: boolean }>> {
  const r = await apiCall<{ source?: unknown; text?: unknown; cut?: unknown }>(`/api/radar/context/${encodeURIComponent(id)}`);
  if (!r.ok) return r;
  const s = SourceSchema.safeParse(r.data?.source);
  return s.success && typeof r.data?.text === 'string' ? { ok: true, data: { source: toSource(s.data), text: r.data.text, cut: r.data.cut === true } } : bad();
}

export async function updateSource(source: ContextSource, patch: { title?: string; topic?: ContextTopic; pinned?: boolean }): Promise<ApiResult<ContextSource>> {
  const r = await apiCall<{ source?: unknown }>(`/api/radar/context/${encodeURIComponent(source.id)}/update`, { method: 'POST', body: { ...patch, version: source.version } });
  if (!r.ok) return r;
  const s = SourceSchema.safeParse(r.data?.source);
  return s.success ? { ok: true, data: toSource(s.data) } : bad();
}

export async function deleteSource(source: ContextSource): Promise<ApiResult<true>> {
  const r = await apiCall<unknown>(`/api/radar/context/${encodeURIComponent(source.id)}/delete`, { method: 'POST', body: { version: source.version } });
  return r.ok ? { ok: true, data: true } : r;
}

export async function previewContext(q: string): Promise<ApiResult<ContextPreview>> {
  const r = await apiCall<{ text?: unknown; sources?: unknown; chars?: unknown }>(`/api/radar/context/preview?q=${encodeURIComponent(q.slice(0, 500))}`);
  if (!r.ok) return r;
  const sources = list(z.object({ id: z.string(), title: z.string(), topic }), r.data?.sources, (s) => s);
  return { ok: true, data: { text: typeof r.data?.text === 'string' ? r.data.text : null, sources, chars: typeof r.data?.chars === 'number' ? r.data.chars : 0 } };
}
