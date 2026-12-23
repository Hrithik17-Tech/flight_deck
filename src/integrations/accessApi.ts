import { z } from 'zod';
import { apiCall, type ApiResult } from './api';

/**
 * Users & Access on FlightDeck's server (super admin only): who can sign in, with which role, and which screens each
 * role and person sees. A one-time password comes back once, in the answer that made it; nothing is e-mailed.
 * Every answer is checked before the page uses it.
 */

const text = z.string().nullable().catch(null);

const EntrySchema = z.object({
  id: z.number().int(),
  username: z.string(),
  displayName: z.string(),
  kind: z.enum(['super_admin', 'seat', 'employee']),
  role: z.string().nullable(),
  personaId: text,
  canSignIn: z.boolean(),
  hasSignIn: z.boolean(),
  active: z.boolean(),
  locked: z.boolean().catch(false),
  mustChangePassword: z.boolean().catch(false),
  lastLoginAt: text,
  employeeCode: text,
  email: text,
  department: text,
  designation: text,
  company: text,
  employmentStatus: text,
});

export type AccessEntry = z.infer<typeof EntrySchema>;

const RuleMap = z.record(z.string(), z.record(z.string(), z.boolean())).catch({});
const RulesSchema = z.object({ roles: RuleMap, users: RuleMap });

/** role → screen → open / closed, and user id → screen → open / closed: only what the super admin changed. */
export type AccessRules = z.infer<typeof RulesSchema>;

export interface AccessView {
  people: AccessEntry[];
  rules: AccessRules;
  screens: string[];
  roles: string[];
}

const BAD = 'FlightDeck’s server answered, but not in a way this page understands. Reload the page.';
const bad = <T,>(): ApiResult<T> => ({ ok: false, status: 200, code: 'bad_answer', message: BAD });

export function readAccess(data: unknown): AccessView | null {
  const d = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const rules = RulesSchema.safeParse(d.rules);
  const screens = z.array(z.string()).safeParse(d.screens);
  const roles = z.array(z.string()).safeParse(d.roles);
  if (!rules.success || !screens.success || !roles.success || !Array.isArray(d.people)) return null;
  const people = d.people.flatMap((p) => {
    const r = EntrySchema.safeParse(p);
    return r.success ? [r.data] : [];
  });
  return { people, rules: rules.data, screens: screens.data, roles: roles.data };
}

export async function loadAccess(): Promise<ApiResult<AccessView>> {
  const r = await apiCall<unknown>('/api/admin/access');
  if (!r.ok) return r;
  const v = readAccess(r.data);
  return v ? { ok: true, data: v } : bad();
}

const PersonAnswer = z.object({ person: EntrySchema, oneTimePassword: z.string().optional() });
export type PersonAnswer = z.infer<typeof PersonAnswer>;

async function personCall(path: string, body?: unknown): Promise<ApiResult<PersonAnswer>> {
  const r = await apiCall<unknown>(path, { method: 'POST', ...(body !== undefined ? { body } : {}) });
  if (!r.ok) return r;
  const p = PersonAnswer.safeParse(r.data);
  return p.success ? { ok: true, data: p.data } : bad();
}

/** Gives a role; for an employee without sign-in the answer carries their one-time password. */
export const setRole = (id: number, role: string) => personCall(`/api/admin/access/users/${id}/role`, { role });
export const setActive = (id: number, active: boolean) => personCall(`/api/admin/access/users/${id}/active`, { active });
export const resetPassword = (id: number) => personCall(`/api/admin/access/users/${id}/reset-password`);
export const removeSignIn = (id: number) => personCall(`/api/admin/access/users/${id}/remove-sign-in`);

/** open: true opens, false closes, null goes back to the role's setting or the built-in rule. */
export async function setScreenRule(kind: 'role' | 'user', subject: string, screen: string, open: boolean | null): Promise<ApiResult<AccessRules>> {
  const r = await apiCall<{ rules?: unknown }>('/api/admin/access/rules', { method: 'POST', body: { kind, subject, screen, open } });
  if (!r.ok) return r;
  const rules = RulesSchema.safeParse(r.data?.rules);
  return rules.success ? { ok: true, data: rules.data } : bad();
}
