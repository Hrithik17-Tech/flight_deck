import { useReducedMotion } from 'framer-motion';
import { useAuthUser, useScreenRules, useSuperAdmin } from '../auth/useAuth';
import { useCallback, useMemo } from 'react';
import { PLAYABLE, personaById } from '../data/people';
import { missionsFor } from '../domain/missions';
import { can } from '../domain/roles';
import { plainText } from '../domain/plain';
import { canOpenPath } from '../domain/screens';
import type { Agent, Mission, Permission, Persona, RequestItem } from '../domain/types';
import { namesOf } from './selectors';
import { type StoreActions, useStore } from './useStore';

export function useActions(): StoreActions {
  return useStore((s) => s.actions);
}

export function usePersona(): Persona {
  const id = useStore((s) => s.personaId);
  return personaById(id) ?? PLAYABLE[0];
}

export function useCan(permission: Permission): boolean {
  const persona = usePersona();
  const perms = useStore((s) => s.sim.perms);
  return can(perms, persona.role, permission);
}

/**
 * The name to greet and show for the current seat: the signed-in person's own name when they sit in their own seat
 * (an employee given a role sits in that role's seat), else the seat's persona.
 */
export function useMyName(): string {
  const persona = usePersona();
  const user = useAuthUser();
  return user && !user.superAdmin && user.personaId === persona.id ? user.displayName : persona.name;
}

/** Can the current seat open this in-app path? Follows the permission matrix; the super admin opens everything. */
export function useCanOpen(): (path: string) => boolean {
  const role = usePersona().role;
  const perms = useStore((s) => s.sim.perms);
  const superAdmin = useSuperAdmin();
  const rules = useScreenRules();
  return useCallback((path: string) => canOpenPath(perms, role, path, superAdmin, rules), [perms, role, superAdmin, rules]);
}

/** False when sign-in holds this person in their own seat. Only the super admin switches seats. */
export function useCanSwitchSeat(): boolean {
  return useStore((s) => s.seatLock === null);
}

/** The current seat's missions, without the ones on screens it can't open. */
export function useMyMissions(): Mission[] {
  const role = usePersona().role;
  const perms = useStore((s) => s.sim.perms);
  const rules = useScreenRules();
  return useMemo(() => missionsFor(role, perms, rules), [role, perms, rules]);
}

export function useNow(): number {
  return useStore((s) => s.sim.now);
}

export function useEra() {
  return useStore((s) => s.sim.era);
}

/** Animations are on unless the OS or the person's own setting asks for reduced motion. */
export function useMotionOn(): boolean {
  const osReduce = useReducedMotion();
  const prefReduce = useStore((s) => s.prefs.reduceMotion);
  return !osReduce && !prefReduce;
}

export function useExpert(): boolean {
  return useStore((s) => s.prefs.depth === 'expert');
}

/** Simple view: text without gate and level codes. Expert view: the text as it is. */
export function usePlain(): (text: string) => string {
  const expert = useExpert();
  return useCallback((text: string) => (expert ? text : plainText(text)), [expert]);
}

/** id → display name (people, agents, subagents, Flight Control). Recomputed only when agents change. */
export function useNames(): Record<string, string> {
  const agents = useStore((s) => s.sim.agents);
  const subagents = useStore((s) => s.sim.subagents);
  return useMemo(() => namesOf({ agents, subagents } as Parameters<typeof namesOf>[0]), [agents, subagents]);
}

export function useRequest(id: string | undefined): RequestItem | undefined {
  return useStore((s) => (id ? s.sim.requests.find((r) => r.id === id) : undefined));
}

export function useAgent(id: string | undefined): Agent | undefined {
  return useStore((s) => (id ? s.sim.agents.find((a) => a.id === id) : undefined));
}
