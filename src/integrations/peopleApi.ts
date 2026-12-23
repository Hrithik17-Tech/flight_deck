import { z } from 'zod';
import { apiCall, type ApiResult } from './api';

/**
 * People from ZingHR, TLE's HR system, on FlightDeck's server (super admin only). A sync runs in the background on
 * the server; the page asks how it is going until it ends. Every answer is checked before the page uses it.
 */

const text = z.string().nullable().catch(null);

const PersonSchema = z.object({
  id: z.number(),
  employeeCode: z.string(),
  employeeName: z.string(),
  email: text,
  department: text,
  subDepartment: text,
  designation: text,
  grade: text,
  employmentStatus: text,
  reportingManagerName: text,
  reportingManagerCode: text,
  reportingManagerEmail: text,
  attributeTypeUnitCode: text,
  syncedAt: text,
});

export type Person = z.infer<typeof PersonSchema>;

const count = z.number().int().nonnegative().optional().catch(undefined);

const LastSchema = z.object({
  at: z.string(),
  outcome: z.enum(['ok', 'error']),
  by: z.string().nullable().catch(null),
  seen: count,
  inCompanies: count,
  added: count,
  updated: count,
  unchanged: count,
  notActive: count,
  skipped: count,
  error: z.string().optional().catch(undefined),
});

export type LastSync = z.infer<typeof LastSchema>;

const SyncSchema = z.object({
  configured: z.boolean(),
  companies: z.array(z.string()).catch([]),
  running: z.boolean(),
  startedAt: z.string().nullable().catch(null),
  startedBy: z.string().nullable().catch(null),
  last: LastSchema.nullable().catch(null),
});

export type SyncState = z.infer<typeof SyncSchema>;

export interface PeopleView {
  people: Person[];
  sync: SyncState;
}

const BAD = 'FlightDeck’s server answered, but not in a way this page understands. Reload the page.';
const bad = <T,>(): ApiResult<T> => ({ ok: false, status: 200, code: 'bad_answer', message: BAD });

export function readPeople(data: unknown): PeopleView | null {
  const d = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const sync = SyncSchema.safeParse(d.sync);
  if (!sync.success) return null;
  const people = (Array.isArray(d.people) ? d.people : []).flatMap((p) => {
    const r = PersonSchema.safeParse(p);
    return r.success ? [r.data] : [];
  });
  return { people, sync: sync.data };
}

export async function loadPeople(): Promise<ApiResult<PeopleView>> {
  const r = await apiCall<unknown>('/api/admin/people');
  if (!r.ok) return r;
  const v = readPeople(r.data);
  return v ? { ok: true, data: v } : bad();
}

async function syncCall(method: 'GET' | 'POST'): Promise<ApiResult<SyncState>> {
  const r = await apiCall<{ sync?: unknown }>('/api/admin/people/sync', { method });
  if (!r.ok) return r;
  const s = SyncSchema.safeParse(r.data?.sync);
  return s.success ? { ok: true, data: s.data } : bad();
}

/** Starts a sync (or joins the one running). */
export const startSync = (): Promise<ApiResult<SyncState>> => syncCall('POST');
export const readSync = (): Promise<ApiResult<SyncState>> => syncCall('GET');
