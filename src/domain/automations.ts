import { scoreCommand } from './levels';
import { can, ROLES } from './roles';
import { istDayStart } from './time';
import type {
  Automation,
  AutomationAction,
  AutomationMode,
  AutomationTrigger,
  Env,
  FactorScore,
  Factors,
  Level,
  Permission,
  Role,
} from './types';

/**
 * Automations: "when this happens, do that", written once by a named person.
 *
 * Who does what:
 *  - Flight Control watches for the trigger (plain rules, no AI) and starts the run.
 *  - The agent that owns the catalogue command does the action, after its usual readback.
 *  - The Messenger subagent tells the chosen people on Google Chat, with an Undo when there is one.
 *  - Every run, real or dry, goes into the black box.
 *
 * Rules (gap filled: the Blueprint had five fixed auto-fix switches and no way to add one):
 *  1. The level comes from the command catalogue, never from the person or the agent.
 *  2. Owner-key actions (L4) are never automated.
 *  3. "Do it, then tell" (L1) is a pre-approval: it needs the switch permission for that
 *     environment, the same as the auto-fix switches (production: manager or Head of Technology).
 *  4. "Get it ready, then ask" keeps the approval: the level's approver still says yes every time.
 *  5. Every new automation starts as a dry run; it can be switched on only after one dry run.
 *  6. A daily cap: past it, the run is skipped and the owner is told.
 *  7. Anyone who can pause an agent can pause an automation.
 */

export const ENV_WHERE: Record<Env, FactorScore> = { dev: 1, uat: 2, master: 3 };

export const ENV_PLAIN: Record<Env | 'any', string> = { dev: 'Development', uat: 'UAT', master: 'Production', any: 'Anywhere' };

/** The factors for an action in a chosen environment: the environment sets "where it runs". */
export function actionFactors(action: AutomationAction, env: Env | 'any'): Factors {
  if (!action.envScoped || env === 'any') return action.factors;
  return { ...action.factors, where: ENV_WHERE[env] };
}

/** The level when the agent has to ask (nobody switched it on in advance). */
export function askLevel(action: AutomationAction, env: Env | 'any'): Level {
  return scoreCommand(actionFactors(action, env), {
    floor: action.floor,
    ownerList: action.ownerList,
    switchable: action.switchable,
    switchedOn: false,
  }).level;
}

export interface ModeOption {
  mode: AutomationMode;
  level: Level;
  label: string;
  plain: string;
}

export const MODE_LABEL: Record<AutomationMode, string> = {
  do: 'Just do it',
  do_tell: 'Do it, then tell',
  ask: 'Get it ready, then ask',
};

/** The ways this action may run in this environment. Empty: it can never be automated. */
export function modesFor(action: AutomationAction, env: Env | 'any'): ModeOption[] {
  const ask = askLevel(action, env);
  if (ask >= 4) return [];
  if (ask === 0) {
    return [{ mode: 'do', level: 0, label: MODE_LABEL.do, plain: 'It only drafts, tests, files or tells. Nothing running changes, so nobody needs to say yes.' }];
  }
  const askOption: ModeOption = {
    mode: 'ask',
    level: ask,
    label: MODE_LABEL.ask,
    plain: 'The agent gathers the evidence and prepares the action, then the right person says yes each time. At night it waits for the morning list.',
  };
  if (!action.switchable) return [askOption];
  return [
    { mode: 'do_tell', level: 1, label: MODE_LABEL.do_tell, plain: 'You say yes once, now. The agent acts at once, then tells people, with an Undo.' },
    askOption,
  ];
}

export interface RightsCheck {
  ok: boolean;
  reason: string;
  /** The permission that is missing, for "who can" hints. */
  needs?: Permission;
}

export const CREATORS_PLAIN = 'Creating automations is for the people who run the pipeline: developers, tech leads, QA, managers, the Head of Technology, the pipeline owner, Security and Cloud.';

/** May this role save (or switch on) an automation with this mode and level in this environment? */
export function createRights(
  perms: Record<Role, Permission[]>,
  role: Role,
  mode: AutomationMode,
  level: Level,
  env: Env | 'any',
): RightsCheck {
  if (!can(perms, role, 'automations.manage')) return { ok: false, reason: CREATORS_PLAIN, needs: 'automations.manage' };
  if (level >= 4) return { ok: false, reason: 'Owner-key actions (L4) are never automated. They always need two or three people.' };
  if (mode === 'do_tell') {
    const needs: Permission = env === 'master' ? 'switches.prod' : 'switches.nonProd';
    if (!can(perms, role, needs)) {
      return {
        ok: false,
        needs,
        reason: env === 'master'
          ? 'Saying yes in advance in production is for the manager or the Head of Technology, the same as the production switches.'
          : 'Saying yes in advance in dev or UAT is for tech leads, managers, the Head of Technology, the pipeline owner and Cloud.',
      };
    }
    return { ok: true, reason: 'You hold the switch for this environment, so you can say yes in advance.' };
  }
  if (mode === 'ask') return { ok: true, reason: `The agent still asks for a yes every time (L${level}).` };
  return { ok: true, reason: 'Nothing running changes, so nobody needs to say yes.' };
}

/** Pause: the owner, or anyone who can pause an agent. */
export function canPause(perms: Record<Role, Permission[]>, role: Role, personaId: string, a: Pick<Automation, 'ownerId'>): boolean {
  return a.ownerId === personaId || can(perms, role, 'agents.pause') || can(perms, role, 'roles.manage');
}

export function hasDryRun(a: Pick<Automation, 'runs' | 'dryRunAt'>): boolean {
  return a.dryRunAt !== undefined || a.runs.some((r) => r.dry);
}

/** What a person sees on every automations screen. People call a dry run a "test". */
export type AutomationStage = 'fresh' | 'tested' | 'on' | 'paused';
export const STAGE_LABEL: Readonly<Record<AutomationStage, string>> = { fresh: 'Not on yet', tested: 'Tested', on: 'On', paused: 'Paused' };

export function automationStage(a: Pick<Automation, 'status' | 'runs' | 'dryRunAt'>): AutomationStage {
  if (a.status === 'trial') return hasDryRun(a) ? 'tested' : 'fresh';
  return a.status;
}

/** Runs that really happened (not dry, not skipped) since IST midnight. */
export function runsToday(a: Pick<Automation, 'runs'>, now: number): number {
  const start = istDayStart(now);
  return a.runs.filter((r) => !r.dry && r.result !== 'skipped' && r.at >= start).length;
}

/** Did the clock pass the trigger's hour between `before` and `now`? */
export function clockFires(atHour: number | undefined, before: number, now: number): boolean {
  if (atHour === undefined || now <= before) return false;
  for (let day = istDayStart(before); day <= now; day += 24 * 3_600_000) {
    const at = day + atHour * 3_600_000;
    if (before < at && now >= at) return true;
  }
  return false;
}

export function scopeText(project: string, env: Env | 'any', projectName: (id: string) => string): string {
  const where = project === 'all' ? 'every project' : projectName(project);
  return env === 'any' ? where : `${where} · ${ENV_PLAIN[env]}`;
}

/** The whole rule as one plain sentence. */
export function sentence(
  trigger: Pick<AutomationTrigger, 'label'>,
  action: Pick<AutomationAction, 'label'>,
  opts: { mode: AutomationMode; level: Level; scope: string; agentName: string; tellNames: string[]; undo?: string },
): string {
  const names = listJoin(opts.tellNames);
  const when = `When ${lowerFirst(trigger.label)} (${opts.scope})`;
  if (opts.mode === 'ask') {
    const tell = names ? ` and tells ${names} on Google Chat` : '';
    return `${when}, ${opts.agentName} gets ready to ${lowerFirst(action.label)}${tell}, then waits for a yes (L${opts.level}) before it acts.`;
  }
  const tell = names ? `, then tell ${names} on Google Chat` : '';
  const undo = opts.mode === 'do_tell' && opts.undo ? `, with an Undo (${lowerFirst(opts.undo)})` : '';
  return `${when}, ${opts.agentName} will ${lowerFirst(action.label)}${tell}${undo}.`;
}

const KEEP_CASE: readonly Role[] = ['qa', 'head_of_tech', 'security', 'cloud'];

/** A role as a word inside a sentence: "developer", "QA", "Head of Technology". */
export function roleWord(role: Role): string {
  const label = ROLES[role].label;
  return KEEP_CASE.includes(role) ? label : label.toLowerCase();
}

export function listJoin(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Lower-case the first letter only, so “HIGH”, “AM” and “/health” keep their case. */
export function lowerFirst(s: string): string {
  return s ? s[0].toLowerCase() + s.slice(1) : s;
}
