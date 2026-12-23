import { z } from 'zod';
import { apiCall, type ApiResult } from '../integrations/api';
import type { Fetch } from '../integrations/fetchHelpers';

/** Sign-in against FlightDeck's API. Every answer is checked before the app trusts it. */

const UserSchema = z.object({
  id: z.number().int(),
  username: z.string().min(1).max(64),
  displayName: z.string().min(1).max(80),
  role: z.string().min(1).max(32),
  personaId: z.string().regex(/^[a-z]{2,32}$/).nullable(),
  superAdmin: z.boolean(),
  /** Signed in with a one-time password from the super admin: must choose their own first. */
  mustChangePassword: z.boolean().catch(false).default(false),
});

export type AuthUser = z.infer<typeof UserSchema>;

/** What the super admin opened (true) or closed (false) for this person, by screen id; other screens follow the app's rules. */
const ScreenRulesSchema = z.record(z.string(), z.boolean()).catch({}).default({});
export type ScreenRules = Record<string, boolean>;

const SessionSchema = z.object({ token: z.string().regex(/^fd_[A-Za-z0-9_-]{43}$/), expiresAt: z.string(), user: UserSchema, screens: ScreenRulesSchema });
const MeSchema = z.object({ user: UserSchema, expiresAt: z.string().nullable(), screens: ScreenRulesSchema });

export type Session = z.infer<typeof SessionSchema>;

const BAD_ANSWER = 'FlightDeck’s server answered in a way the app does not understand. Is VITE_API_BASE_URL pointing at the API?';

function checked<T>(r: ApiResult<unknown>, schema: z.ZodType<T, z.ZodTypeDef, unknown>): ApiResult<T> {
  if (!r.ok) return r;
  const parsed = schema.safeParse(r.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, status: 200, code: 'bad_answer', message: BAD_ANSWER };
}

export async function login(username: string, password: string, fetchImpl?: Fetch): Promise<ApiResult<Session>> {
  return checked(await apiCall('/api/auth/login', { method: 'POST', body: { username: username.trim().toLowerCase(), password }, ...(fetchImpl ? { fetchImpl } : {}) }), SessionSchema);
}

/** Who the stored token belongs to (the token is sent by apiCall). */
export async function fetchMe(fetchImpl?: Fetch): Promise<ApiResult<z.infer<typeof MeSchema>>> {
  return checked(await apiCall('/api/auth/me', fetchImpl ? { fetchImpl } : {}), MeSchema);
}

export async function logout(fetchImpl?: Fetch): Promise<void> {
  await apiCall('/api/auth/logout', { method: 'POST', timeoutMs: 10_000, ...(fetchImpl ? { fetchImpl } : {}) });
}

/** Change the signed-in account's own password. Other sessions are signed out; this one stays. */
export async function changePassword(currentPassword: string, newPassword: string, fetchImpl?: Fetch): Promise<ApiResult<{ otherSessionsSignedOut: number }>> {
  return checked(
    await apiCall('/api/auth/password', { method: 'POST', body: { currentPassword, newPassword }, ...(fetchImpl ? { fetchImpl } : {}) }),
    z.object({ otherSessionsSignedOut: z.number().int().min(0) }),
  );
}
