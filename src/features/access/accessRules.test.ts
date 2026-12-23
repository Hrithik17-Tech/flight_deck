import { describe, expect, it } from 'vitest';
import { canOpenPath, SCREENS, USERS_ACCESS_PATH } from '../../domain/screens';
import { DEFAULT_PERMISSIONS } from '../../domain/roles';
import type { AccessEntry, AccessRules } from '../../integrations/accessApi';
import { forPerson, forRole, matches, openCount, roleRuleFor } from './accessRules';

const perms = DEFAULT_PERMISSIONS;
const screen = (id: string) => SCREENS.find((s) => s.id === id)!;
const none: AccessRules = { roles: {}, users: {} };

const entry = (over: Partial<AccessEntry>): AccessEntry => ({
  id: 7, username: 'tl1001', displayName: 'Priya Iyer', kind: 'employee', role: 'developer', personaId: 'kabir', canSignIn: true, hasSignIn: true,
  active: true, locked: false, mustChangePassword: false, lastLoginAt: null, employeeCode: 'TL1001', email: 'tl1001@teamlease.com',
  department: 'Technology', designation: 'Engineer', company: 'TeamLeaseEdtechLimited', employmentStatus: 'Active', ...over,
});

describe('Users & Access rules', () => {
  it('follow the built-in rule until the super admin changes a role, then a person', () => {
    expect(forRole(perms, none, 'developer', screen('architecture'))).toEqual({ open: true, builtIn: true, changed: false });
    expect(forRole(perms, none, 'requester', screen('architecture')).open).toBe(false);

    const roleClosed: AccessRules = { roles: { developer: { architecture: false } }, users: {} };
    expect(forRole(perms, roleClosed, 'developer', screen('architecture'))).toEqual({ open: false, builtIn: true, changed: true });
    expect(forPerson(perms, roleClosed, entry({}), screen('architecture'))).toEqual({ open: false, source: 'role', roleOpen: false });

    const personOpen: AccessRules = { ...roleClosed, users: { 7: { architecture: true } } };
    expect(forPerson(perms, personOpen, entry({}), screen('architecture'))).toEqual({ open: true, source: 'person', roleOpen: false });
    expect(forPerson(perms, personOpen, entry({ id: 8 }), screen('architecture')).open).toBe(false);
    expect(openCount(perms, personOpen, entry({})) - openCount(perms, roleClosed, entry({}))).toBe(1);
  });

  it('store no rule when the choice is the built-in rule anyway', () => {
    expect(roleRuleFor(true, true)).toBeNull();
    expect(roleRuleFor(true, false)).toBe(false);
    expect(roleRuleFor(false, true)).toBe(true);
  });

  it('decide which paths open in the app, and never open the super admin’s own screens', () => {
    expect(canOpenPath(perms, 'developer', '/requests', false, { requests: false })).toBe(false);
    expect(canOpenPath(perms, 'requester', '/architecture', false, { architecture: true })).toBe(true);
    expect(canOpenPath(perms, 'developer', '/requests')).toBe(true);
    expect(canOpenPath(perms, 'developer', USERS_ACCESS_PATH, false, { 'users-access': true })).toBe(false);
    expect(canOpenPath(perms, 'developer', USERS_ACCESS_PATH, true)).toBe(true);
  });

  it('filter people by sign-in and search their details', () => {
    const off = entry({ id: 2, active: false, canSignIn: false });
    const plain = entry({ id: 3, hasSignIn: false, canSignIn: false, role: null, displayName: 'Arjun Das', department: 'Finance' });
    expect([entry({}), off, plain].filter((p) => matches(p, 'signIn', '')).map((p) => p.id)).toEqual([7]);
    expect([entry({}), off, plain].filter((p) => matches(p, 'off', '')).map((p) => p.id)).toEqual([2]);
    expect([entry({}), off, plain].filter((p) => matches(p, 'none', '')).map((p) => p.id)).toEqual([3]);
    expect([entry({}), off, plain].filter((p) => matches(p, 'all', 'finance')).map((p) => p.id)).toEqual([3]);
  });
});
