import { canOpenScreen, SCREENS, type ScreenAccess } from '../../domain/screens';
import type { Permission, Role } from '../../domain/types';
import type { AccessEntry, AccessRules } from '../../integrations/accessApi';

/**
 * How Users & Access works out who sees a screen: the person's own rule, else their role's rule, else the built-in
 * rule (the permission matrix). The server keeps only the rules the super admin changed.
 */

export type Perms = Record<Role, Permission[]>;
export type Source = 'person' | 'role' | 'built-in';

/** The screens Users & Access can give out: every screen but the super admin's own. */
export const GIVEABLE_SCREENS: readonly ScreenAccess[] = SCREENS;

export function forRole(perms: Perms, rules: AccessRules, role: Role, screen: ScreenAccess): { open: boolean; builtIn: boolean; changed: boolean } {
  const builtIn = canOpenScreen(perms, role, screen);
  const rule = rules.roles[role]?.[screen.id];
  return { open: rule ?? builtIn, builtIn, changed: rule !== undefined };
}

export function forPerson(perms: Perms, rules: AccessRules, person: Pick<AccessEntry, 'id' | 'role'>, screen: ScreenAccess): { open: boolean; source: Source; roleOpen: boolean } {
  const role = (person.role ?? 'requester') as Role;
  const roleView = forRole(perms, rules, role, screen);
  const own = rules.users[String(person.id)]?.[screen.id];
  if (own !== undefined) return { open: own, source: 'person', roleOpen: roleView.open };
  return { open: roleView.open, source: roleView.changed ? 'role' : 'built-in', roleOpen: roleView.open };
}

/** The rule to store so the role's screen ends up open or closed: none when that is the built-in rule anyway. */
export const roleRuleFor = (builtIn: boolean, open: boolean): boolean | null => (open === builtIn ? null : open);

/** How many screens a person sees, out of the giveable ones. */
export function openCount(perms: Perms, rules: AccessRules, person: Pick<AccessEntry, 'id' | 'role'>): number {
  return GIVEABLE_SCREENS.filter((s) => forPerson(perms, rules, person, s).open).length;
}

export type PeopleFilter = 'all' | 'signIn' | 'off' | 'none';

export function matches(p: AccessEntry, filter: PeopleFilter, query: string): boolean {
  if (filter === 'signIn' && !p.canSignIn) return false;
  if (filter === 'off' && !(p.hasSignIn && !p.active)) return false;
  if (filter === 'none' && p.hasSignIn) return false;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [p.displayName, p.username, p.employeeCode, p.email, p.department, p.designation, p.role, p.company].some((v) => v?.toLowerCase().includes(q));
}
