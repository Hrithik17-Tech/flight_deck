import { can, ROLE_ORDER } from './roles';
import type { Permission, Role } from './types';

/**
 * Which seat opens which screen. Most screens follow the permission matrix, so when the pipeline
 * owner changes a role's permissions, that role's menu changes with it. The demo floor runs in the
 * browser on made-up data, so for it hiding a screen is a convenience, not the security; what the
 * server holds (sign-in, the Radar's agents and memory) the server guards itself.
 */

export type ScreenId =
  | 'home' | 'requests' | 'approvals' | 'architecture' | 'crew' | 'team' | 'hangar' | 'memory'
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
  { id: 'requests', path: '/requests', label: 'Requests', everyone: true, why: 'Everyone raises requests and follows them; the server decides who raises, answers and approves what.' },
  { id: 'approvals', path: '/approvals', label: 'Approvals', everyone: true, why: 'Everyone has decisions to make; the list only shows yours.' },
  // Live: the team's Architecture Agent through FlightDeck's API, which checks the same roles on every call.
  { id: 'architecture', path: '/architecture', label: 'Architecture', roles: ['developer', 'tech_lead', 'head_of_tech', 'admin'], why: 'It is for the people who design and sign off new systems: developers, tech leads, the Head of Technology and the pipeline owner.' },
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
 * Super admin screens: open to the super admin account only, whatever seat it sits in, and to
 * nobody else. They stay out of SCREENS because no seat or permission opens them. The server
 * refuses their data to anyone else as well (flight_deck_backend checks the account on every call).
 * Change the radar's address here only.
 */
export const OPPORTUNITY_RADAR_PATH = '/opportunity-radar';
/** "Understand this module": the walkthrough on sample data, under the live Radar. */
export const OPPORTUNITY_RADAR_UNDERSTAND_PATH = `${OPPORTUNITY_RADAR_PATH}/understand`;
/** Business context: subject experts teach the Radar's agents how TLE works. */
export const OPPORTUNITY_RADAR_CONTEXT_PATH = `${OPPORTUNITY_RADAR_PATH}/context`;
/** People from ZingHR, TLE's HR system, and the Sync button. */
export const PEOPLE_PATH = '/people';
/** Users & Access: sign-in, roles and screens for everyone. */
export const USERS_ACCESS_PATH = '/users-access';
export const SUPER_ADMIN_PATHS: readonly string[] = [OPPORTUNITY_RADAR_PATH, PEOPLE_PATH, USERS_ACCESS_PATH];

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

export function isSuperAdminPath(pathname: string): boolean {
  const clean = normalizePath(pathname);
  return SUPER_ADMIN_PATHS.some((p) => clean === p || clean.startsWith(`${p}/`));
}

/** The super admin's changes for one person, by screen id: true opens, false closes. Set in Users & Access. */
export type ScreenRules = Readonly<Record<string, boolean>>;

/** A screen for this role, with the super admin's rules for the person over the built-in rule. */
export function screenOpen(perms: Record<Role, Permission[]>, role: Role, screen: ScreenAccess, rules: ScreenRules = {}): boolean {
  const rule = rules[screen.id];
  return rule ?? canOpenScreen(perms, role, screen);
}

/**
 * The super admin opens every path. Super admin screens are closed to everyone else. Other pages
 * outside the screen list (the story, unknown links) stay open to everyone. The super admin's rules for the
 * person (Users & Access) come before the built-in rule.
 */
export function canOpenPath(perms: Record<Role, Permission[]>, role: Role, pathname: string, superAdmin = false, rules: ScreenRules = {}): boolean {
  if (superAdmin) return true;
  if (isSuperAdminPath(pathname)) return false;
  const screen = screenForPath(pathname);
  return !screen || screenOpen(perms, role, screen, rules);
}

export function screensFor(perms: Record<Role, Permission[]>, role: Role): ScreenAccess[] {
  return SCREENS.filter((s) => canOpenScreen(perms, role, s));
}

export function rolesForScreen(perms: Record<Role, Permission[]>, screen: ScreenAccess): Role[] {
  return ROLE_ORDER.filter((r) => canOpenScreen(perms, r, screen));
}
