import { can, ROLE_ORDER } from './roles';
import type { Permission, Role } from './types';

/**
 * Which seat opens which screen. Most screens follow the permission matrix, so when the pipeline
 * owner changes a role's permissions, that role's menu changes with it. In the real build the
 * server refuses the data as well: hiding a menu item is a convenience, not the security.
 */

export type ScreenId =
  | 'home' | 'requests' | 'approvals' | 'crew' | 'team' | 'hangar' | 'memory'
  | 'budgets' | 'rules' | 'controls' | 'automations' | 'audit' | 'scoreboard' | 'roadmap';

export interface ScreenAccess {
  id: ScreenId;
  path: string;
  label: string;
  /** Plain words: who the screen is for. Shown when someone else lands on it. */
  why: string;
  everyone?: boolean;
  /** Open to any role holding at least one of these permissions. */
  anyOf?: readonly Permission[];
  /** Open to these roles, for screens no permission describes. */
  roles?: readonly Role[];
}

const APPROVERS: readonly Permission[] = [
  'roles.manage', 'gate.H1', 'gate.H2.business', 'gate.H2.tech', 'gate.H3', 'gate.H4', 'gate.H5.qa', 'gate.H6.manager',
  'level.L2', 'level.L3', 'level.L4.tech', 'level.L4.cloud', 'level.L4.privacy', 'budget.setDept',
];

export const SCREENS: readonly ScreenAccess[] = [
  { id: 'home', path: '/', label: 'Home', everyone: true, why: 'Everyone starts here.' },
  { id: 'requests', path: '/requests', label: 'Requests', everyone: true, why: 'Everyone raises and follows requests; walls decide what each person sees inside.' },
  { id: 'approvals', path: '/approvals', label: 'Approvals', everyone: true, why: 'Everyone has decisions to make; the list only shows yours.' },
  { id: 'crew', path: '/crew', label: 'Crew', everyone: true, why: 'Everyone can see which agents work on their requests.' },
  { id: 'team', path: '/team', label: 'Team agents', anyOf: ['agents.manage', 'agents.pause', 'see.buildPrompts'], why: 'It is for the people who build, run or stop agents.' },
  { id: 'hangar', path: '/hangar', label: 'Hangar', anyOf: ['agents.manage'], roles: ['admin'], why: 'Only the pipeline owner adds or changes agents.' },
  { id: 'memory', path: '/memory', label: 'Memory', anyOf: ['request.viewAll'], why: 'It shows code and data across every request, so it is for people who work across requests.' },
  { id: 'budgets', path: '/budgets', label: 'Budgets', anyOf: ['budget.view'], why: 'It is for the people who watch or set AI spend.' },
  { id: 'rules', path: '/rules', label: 'Rules', anyOf: APPROVERS, roles: ['admin'], why: 'It is for people who approve work beyond their own requests, or manage roles.' },
  { id: 'controls', path: '/controls', label: 'Controls', anyOf: ['switches.nonProd', 'switches.prod', 'agents.pause'], why: 'It is for the people allowed to flip switches or pause agents.' },
  { id: 'automations', path: '/automations', label: 'Automations', anyOf: ['automations.manage'], why: 'It is for the people who run the pipeline: they decide what agents may do on their own.' },
  { id: 'audit', path: '/audit', label: 'Black box', anyOf: ['audit.view'], why: 'It is for leads, finance and the platform team who check what happened.' },
  { id: 'scoreboard', path: '/scoreboard', label: 'Scoreboard', roles: ['product_owner', 'tech_lead', 'manager', 'head_of_tech', 'finance', 'admin'], why: 'It is for the people who answer for value, speed and quality.' },
  { id: 'roadmap', path: '/roadmap', label: 'Roadmap', roles: ['product_owner', 'tech_lead', 'manager', 'head_of_tech', 'admin'], why: 'It is for the people who plan how the pipeline grows.' },
];

/**
 * Unlisted pages: kept out of SCREENS and the menu, so no seat sees them listed, and open to anyone
 * who has the link (canOpenPath lets every path outside SCREENS through). Hidden, not secured: the
 * path still sits in the JS bundle. Change the radar's address here only.
 */
export const OPPORTUNITY_RADAR_PATH = '/opportunity-radar';
export const UNLISTED_PATHS: readonly string[] = [OPPORTUNITY_RADAR_PATH];

/** Lower-case, no query or hash, single slashes, no trailing slash. The router ignores case, so the gate must too. */
export function normalizePath(pathname: string): string {
  const p = (pathname.split(/[?#]/)[0] || '/').toLowerCase().replace(/\/{2,}/g, '/');
  return p.length > 1 ? p.replace(/\/+$/, '') || '/' : '/';
}

/** The item whose path is the longest match for this location ("/" only matches itself). */
export function longestPathMatch<T extends { path: string }>(items: readonly T[], pathname: string): T | undefined {
  const clean = normalizePath(pathname);
  let best: T | undefined;
  for (const item of items) {
    const hit = item.path === '/' ? clean === '/' : clean === item.path || clean.startsWith(`${item.path}/`);
    if (hit && (!best || item.path.length > best.path.length)) best = item;
  }
  return best;
}

export function screenForPath(pathname: string): ScreenAccess | undefined {
  return longestPathMatch(SCREENS, pathname);
}

export function canOpenScreen(perms: Record<Role, Permission[]>, role: Role, screen: ScreenAccess): boolean {
  if (screen.everyone) return true;
  if (screen.roles?.includes(role)) return true;
  return screen.anyOf?.some((p) => can(perms, role, p)) ?? false;
}

/** Pages outside the screen list (the story, unknown links) stay open to everyone. */
export function canOpenPath(perms: Record<Role, Permission[]>, role: Role, pathname: string): boolean {
  const screen = screenForPath(pathname);
  return !screen || canOpenScreen(perms, role, screen);
}

export function screensFor(perms: Record<Role, Permission[]>, role: Role): ScreenAccess[] {
  return SCREENS.filter((s) => canOpenScreen(perms, role, s));
}

export function rolesForScreen(perms: Record<Role, Permission[]>, screen: ScreenAccess): Role[] {
  return ROLE_ORDER.filter((r) => canOpenScreen(perms, r, screen));
}
