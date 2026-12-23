import {
  Bot, DraftingCompass, Fuel, Gauge, Hammer, Home, Inbox, KeyRound, Map, Network, Radar, ScrollText, Send, ShieldCheck, SlidersHorizontal, Trophy, Users, Warehouse, Zap, type LucideIcon,
} from 'lucide-react';
import { isSuperAdminPath, OPPORTUNITY_RADAR_PATH, PEOPLE_PATH, USERS_ACCESS_PATH } from '../domain/screens';

export interface NavItem {
  to: string;
  label: string;
  /** A few plain words under the label in the wide sidebar. */
  hint: string;
  icon: LucideIcon;
  badge?: 'inbox';
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  {
    label: 'Work',
    items: [
      { to: '/', label: 'Home', hint: 'Your day at a glance', icon: Home },
      { to: '/requests', label: 'Requests', hint: 'Ask FlightDeck, follow it to live', icon: Send },
      { to: '/approvals', label: 'Approvals', hint: 'Waiting for your yes', icon: Inbox, badge: 'inbox' },
      { to: '/architecture', label: 'Architecture', hint: 'Design with the agent, live', icon: DraftingCompass },
    ],
  },
  {
    label: 'Agents',
    items: [
      { to: '/crew', label: 'Crew', hint: 'Agents in harmony', icon: Bot },
      { to: '/team', label: 'Team agents', hint: 'What our developers built', icon: Hammer },
      { to: '/hangar', label: 'Hangar', hint: 'Build and import agents', icon: Warehouse },
      { to: '/memory', label: 'Memory', hint: 'The project graph', icon: Network },
    ],
  },
  {
    label: 'Control',
    items: [
      { to: '/budgets', label: 'Budgets', hint: 'AI fuel per department', icon: Fuel },
      { to: '/rules', label: 'Rules', hint: 'Roles, walls, L0–L4', icon: KeyRound },
      { to: '/controls', label: 'Controls', hint: 'Switches and pauses', icon: SlidersHorizontal },
      { to: '/automations', label: 'Automations', hint: 'When this happens, do that', icon: Zap },
      { to: '/audit', label: 'Black box', hint: 'Every action, recorded', icon: ScrollText },
    ],
  },
  {
    label: 'Big picture',
    items: [
      { to: '/scoreboard', label: 'Scoreboard', hint: 'Value, speed, quality', icon: Trophy },
      { to: '/roadmap', label: 'Roadmap', hint: 'From pilot to one app', icon: Map },
    ],
  },
  {
    // Shown to the super admin only (canOpenPath closes these paths to everyone else).
    label: 'Super admin',
    items: [
      { to: OPPORTUNITY_RADAR_PATH, label: 'Opportunity Radar', hint: 'New work that grows TLE', icon: Radar },
      { to: PEOPLE_PATH, label: 'People', hint: 'TLE’s employees from ZingHR', icon: Users },
      { to: USERS_ACCESS_PATH, label: 'Users & Access', hint: 'Sign-in, roles and screens', icon: ShieldCheck },
    ],
  },
];

export const ALL_NAV: NavItem[] = NAV.flatMap((g) => g.items);

/** The screens a seat can be given: everything but the super admin's own. */
export const SEAT_NAV: NavItem[] = ALL_NAV.filter((i) => !isSuperAdminPath(i.to));

export const WELCOME_ICON = Gauge;
