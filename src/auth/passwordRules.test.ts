import { describe, expect, it, vi } from 'vitest';
import { changePassword } from './authApi';
import { formProblem } from './ChangePasswordDialog';
import { newPasswordProblem } from './passwordRules';

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const OLD = 'Shared-Seat-Pass-1';

describe('the new password rules (same as the server’s)', () => {
  it('take a long, uncommon password and refuse the usual weak ones', () => {
    expect(newPasswordProblem('asha', OLD, 'orange-kettle-river-42')).toBeNull();
    expect(newPasswordProblem('asha', OLD, 'Admin@1234')).toMatch(/at least 12/);
    expect(newPasswordProblem('asha', OLD, 'Admin@123456')).toMatch(/too easy/);
    expect(newPasswordProblem('asha', OLD, OLD)).toMatch(/not used here before/);
    expect(newPasswordProblem('asha', OLD, 'my-asha-password-9')).toMatch(/username/);
    expect(newPasswordProblem('asha', OLD, 'abababababababab')).toMatch(/different characters/);
  });
});

describe('the change-password form', () => {
  it('asks for the current password, a good new one, and the same one twice', () => {
    expect(formProblem('asha', { current: '', next: 'orange-kettle-river-42', confirm: 'orange-kettle-river-42' })).toMatch(/current password/);
    expect(formProblem('asha', { current: OLD, next: 'short', confirm: 'short' })).toMatch(/at least 12/);
    expect(formProblem('asha', { current: OLD, next: 'orange-kettle-river-42', confirm: 'orange-kettle-river-43' })).toMatch(/don’t match/);
    expect(formProblem('asha', { current: OLD, next: 'orange-kettle-river-42', confirm: 'orange-kettle-river-42' })).toBeNull();
  });
});

describe('the change-password call', () => {
  it('sends both passwords to the API and reads how many other sessions were signed out', async () => {
    const fetchImpl = vi.fn(async () => json({ success: true, data: { otherSessionsSignedOut: 2 } }));
    expect(await changePassword(OLD, 'orange-kettle-river-42', fetchImpl)).toEqual({ ok: true, data: { otherSessionsSignedOut: 2 } });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/auth/password');
    expect(JSON.parse(String(init.body))).toEqual({ currentPassword: OLD, newPassword: 'orange-kettle-river-42' });
  });

  it('passes on the server’s reason', async () => {
    const r = await changePassword('x', 'orange-kettle-river-42', async () => json({ success: false, error: { code: 'wrong_current_password', message: 'Your current password is not right.' } }, 403));
    expect(r).toMatchObject({ ok: false, status: 403, message: 'Your current password is not right.' });
  });
});
