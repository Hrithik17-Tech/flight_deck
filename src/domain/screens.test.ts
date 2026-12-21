import { describe, expect, it } from 'vitest';
import { missionsFor } from './missions';
import { DEFAULT_PERMISSIONS, setPermission } from './roles';
import { canOpenPath, rolesForScreen, screenForPath, screensFor, SCREENS } from './screens';
import type { Role } from './types';

const perms = DEFAULT_PERMISSIONS;
const ids = (role: Role) => screensFor(perms, role).map((s) => s.id);

describe('screenForPath', () => {
  it('matches the longest screen path, including sub-pages', () => {
    expect(screenForPath('/')?.id).toBe('home');
    expect(screenForPath('/hangar/import')?.id).toBe('hangar');
    expect(screenForPath('/crew/agents/poa')?.id).toBe('crew');
    expect(screenForPath('/requests/r-1042')?.id).toBe('requests');
  });

  it('does not match a path that only starts with the same letters', () => {
    expect(screenForPath('/crewmate')).toBeUndefined();
  });

  it('leaves the story and unknown pages open to everyone', () => {
    expect(screenForPath('/welcome')).toBeUndefined();
    expect(canOpenPath(perms, 'requester', '/welcome')).toBe(true);
    expect(canOpenPath(perms, 'requester', '/no-such-page')).toBe(true);
  });
});

describe('screens per seat', () => {
  it('gives a requester only the everyday screens', () => {
    expect(ids('requester')).toEqual(['home', 'requests', 'poa', 'approvals', 'crew']);
  });

  it('gives the pipeline owner every screen', () => {
    expect(ids('admin')).toEqual(SCREENS.map((s) => s.id));
  });

  it('keeps money screens away from builders and testers', () => {
    for (const role of ['developer', 'qa'] as Role[]) {
      expect(ids(role)).not.toContain('budgets');
      expect(ids(role)).not.toContain('audit');
    }
  });

  it('gives finance money and audit screens, not the project graph', () => {
    expect(ids('finance')).toEqual(expect.arrayContaining(['budgets', 'audit', 'scoreboard']));
    expect(ids('finance')).not.toContain('memory');
  });

  it('only lets the pipeline owner into the Hangar', () => {
    expect(rolesForScreen(perms, SCREENS.find((s) => s.id === 'hangar')!)).toEqual(['admin']);
    expect(canOpenPath(perms, 'developer', '/hangar/import')).toBe(false);
  });

  it('follows the permission matrix when the pipeline owner changes it', () => {
    expect(canOpenPath(perms, 'qa', '/budgets')).toBe(false);
    const { perms: next } = setPermission(perms, 'qa', 'budget.view', true);
    expect(canOpenPath(next, 'qa', '/budgets')).toBe(true);
    expect(canOpenPath(perms, 'qa', '/budgets')).toBe(false);
  });

  it('keeps every seat used in the jury demo on its screens', () => {
    const demo: [Role, string][] = [
      ['product_owner', '/approvals'],
      ['requester', '/requests/new'],
      ['developer', '/rules'],
      ['qa', '/rules'],
      ['finance', '/budgets'],
      ['admin', '/team'],
      ['tech_lead', '/memory'],
      ['tech_lead', '/roadmap'],
    ];
    for (const [role, path] of demo) expect(canOpenPath(perms, role, path), `${role} ${path}`).toBe(true);
  });
});

describe('missions follow screen access', () => {
  it('drops missions on screens the seat cannot open', () => {
    const routes = missionsFor('requester', perms).map((m) => m.route);
    expect(routes).not.toContain('/memory');
    expect(routes).toContain('/requests/new');
  });

  it('keeps every mission when no permissions are given', () => {
    expect(missionsFor('requester').length).toBeGreaterThan(missionsFor('requester', perms).length);
  });

  it('never gives a seat a mission it cannot reach', () => {
    for (const role of Object.keys(perms) as Role[]) {
      for (const m of missionsFor(role, perms)) expect(canOpenPath(perms, role, m.route), `${role} ${m.id}`).toBe(true);
    }
  });
});

describe('review fixes', () => {
  it('ignores case, repeated slashes and a trailing slash, like the router does', () => {
    expect(screenForPath('/HANGAR')?.id).toBe('hangar');
    expect(screenForPath('/Rules/')?.id).toBe('rules');
    expect(screenForPath('/hangar//import')?.id).toBe('hangar');
    expect(canOpenPath(perms, 'requester', '/BUDGETS')).toBe(false);
  });

  it('never lets the pipeline owner lose the keys to the matrix or the crew', () => {
    for (const p of ['roles.manage', 'agents.manage'] as const) {
      const r = setPermission(perms, 'admin', p, false);
      expect(r.blocked?.permission).toBe(p);
      expect(r.perms).toBe(perms);
    }
  });

  it('keeps Rules and the Hangar open to the pipeline owner whatever the matrix says', () => {
    const stripped = { ...perms, admin: [] };
    expect(canOpenPath(stripped, 'admin', '/rules')).toBe(true);
    expect(canOpenPath(stripped, 'admin', '/hangar/import')).toBe(true);
  });

  it('still lets other permissions be taken away', () => {
    const r = setPermission(perms, 'admin', 'budget.view', false);
    expect(r.blocked).toBeUndefined();
    expect(canOpenPath(r.perms, 'admin', '/budgets')).toBe(false);
  });
});
