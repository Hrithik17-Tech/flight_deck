import {
  actionFactors,
  askLevel,
  canPause,
  clockFires,
  createRights,
  hasDryRun,
  listJoin,
  modesFor,
  roleWord,
  runsToday,
  scopeText,
} from '../automations';
import { approversFor, LEVEL_SLA_WORKING_HOURS } from '../levels';
import { EV } from '../missions';
import { can, ROLE_ORDER } from '../roles';
import { addWorkingHours } from '../time';
import type {
  Automation,
  AutomationAction,
  AutomationMode,
  AutomationRun,
  AutomationStatus,
  AutomationTrigger,
  CommandRequest,
  Env,
  Persona,
  Role,
} from '../types';
import { addAudit, addFeed, nextId, result, type ActionResult, type SimState } from './state';

export interface AutomationCatalog {
  triggers: AutomationTrigger[];
  actions: AutomationAction[];
  /** Project ids an automation may watch ('all' is always allowed). */
  projects: readonly string[];
  projectName: (id: string) => string;
}

export interface AutomationDraft {
  name: string;
  triggerId: string;
  actionId: string;
  project: string;
  env: Env | 'any';
  mode: AutomationMode;
  tell: Role[];
  maxPerDay: number;
}

/** Agents that can act today. Trial and shadow agents only suggest, planned ones are not on the floor. */
const ACTING = new Set(['live', 'paused', 'resting']);

export interface DraftCheck {
  ok: boolean;
  reason: string;
  trigger?: AutomationTrigger;
  action?: AutomationAction;
  level?: number;
}

function agentReady(state: Pick<SimState, 'agents'>, agentId: string): { ok: boolean; reason: string } {
  if (agentId === 'fc') return { ok: true, reason: '' };
  const agent = state.agents.find((a) => a.id === agentId);
  if (!agent) return { ok: false, reason: 'The agent for this action is not on the floor.' };
  if (agent.status === 'planned') return { ok: false, reason: `The ${agent.name} agent joins in Phase ${agent.phase}. Until then nobody can automate this.` };
  if (!ACTING.has(agent.status)) return { ok: false, reason: `The ${agent.name} agent is in ${agent.status}: it only suggests, so it can’t run an automation yet.` };
  return { ok: true, reason: '' };
}

/** At run time the agent must be live: a paused agent doesn't act, and one resting has hit its daily ceiling. */
function agentActsNow(state: Pick<SimState, 'agents'>, agentId: string): { ok: boolean; reason: string } {
  if (agentId === 'fc') return { ok: true, reason: '' };
  const agent = state.agents.find((a) => a.id === agentId);
  if (agent?.status === 'live') return { ok: true, reason: '' };
  const why: Record<string, string> = { paused: 'is paused', resting: 'has reached its daily ceiling' };
  return { ok: false, reason: `the ${agent?.name ?? agentId} agent ${why[agent?.status ?? ''] ?? `is in ${agent?.status ?? 'no state'}, so it can’t act`}` };
}

/** Everything a person must get right before an automation can be saved, in the order they'd fix it. */
export function checkDraft(state: Pick<SimState, 'agents' | 'perms'>, persona: Pick<Persona, 'role'>, draft: AutomationDraft, catalog: AutomationCatalog): DraftCheck {
  const trigger = catalog.triggers.find((t) => t.id === draft.triggerId);
  const action = catalog.actions.find((a) => a.id === draft.actionId);
  if (!trigger) return { ok: false, reason: 'Pick what should start it.' };
  if (!action) return { ok: false, reason: 'Pick what the agent should do.', trigger };
  const env: Env | 'any' = trigger.scoped || action.envScoped ? draft.env : 'any';
  if ((trigger.scoped || action.envScoped) && env === 'any') return { ok: false, reason: 'Pick the environment it watches.', trigger, action };
  const options = modesFor(action, env);
  if (!options.length) return { ok: false, reason: 'Owner-key actions (L4) are never automated. They always need two or three people.', trigger, action, level: 4 };
  const option = options.find((o) => o.mode === draft.mode);
  if (!option) return { ok: false, reason: 'Pick how it should run.', trigger, action };
  const ready = agentReady(state, action.agentId);
  if (!ready.ok) return { ok: false, reason: ready.reason, trigger, action, level: option.level };
  const rights = createRights(state.perms, persona.role, option.mode, option.level, env);
  if (!rights.ok) return { ok: false, reason: rights.reason, trigger, action, level: option.level };
  if (!Number.isInteger(draft.maxPerDay) || draft.maxPerDay < 1 || draft.maxPerDay > 10) return { ok: false, reason: 'Allow between 1 and 10 runs a day.', trigger, action, level: option.level };
  if (draft.project !== 'all' && !catalog.projects.includes(draft.project)) return { ok: false, reason: 'Pick a project from the list.', trigger, action, level: option.level };
  if (draft.tell.some((r) => !ROLE_ORDER.includes(r))) return { ok: false, reason: 'Only roles in FlightDeck can be told.', trigger, action, level: option.level };
  return { ok: true, reason: rights.reason, trigger, action, level: option.level };
}

function deny(state: SimState, persona: Persona, what: string, why: string): ActionResult {
  const s = addAudit(state, { actor: persona.id, actorKind: 'person', role: persona.role, action: what, result: 'blocked', detail: why });
  return result(s, [], { tone: 'warn', title: 'Can’t do that', body: why });
}

export function createAutomation(state: SimState, persona: Persona, draft: AutomationDraft, catalog: AutomationCatalog): ActionResult {
  const check = checkDraft(state, persona, draft, catalog);
  if (!check.ok || !check.trigger || !check.action || check.level === undefined) return deny(state, persona, `Tried to save automation “${draft.name}”`, check.reason);
  const { trigger, action } = check;
  const env: Env | 'any' = trigger.scoped || action.envScoped ? draft.env : 'any';
  const { id, state: s0 } = nextId(state, 'auto');
  const automation: Automation = {
    id,
    name: draft.name.trim() || action.label,
    triggerId: trigger.id,
    actionId: action.id,
    project: draft.project,
    env,
    scope: scopeText(draft.project, env, catalog.projectName),
    mode: draft.mode,
    level: draft.mode === 'do_tell' ? 1 : draft.mode === 'do' ? 0 : askLevel(action, env),
    factors: actionFactors(action, env),
    triggerLabel: trigger.label,
    actionLabel: action.label,
    actionDone: action.done,
    agentId: action.agentId,
    subagentId: action.subagentId,
    commandId: action.commandId,
    atHour: trigger.atHour,
    undo: draft.mode === 'do_tell' ? action.undo : undefined,
    tell: Array.from(new Set(draft.tell)),
    maxPerDay: Math.round(draft.maxPerDay),
    ownerId: persona.id,
    createdAt: state.now,
    status: 'trial',
    runs: [],
  };
  let s: SimState = { ...s0, automations: [automation, ...s0.automations] };
  s = addAudit(s, { actor: persona.id, actorKind: 'person', role: persona.role, action: `Saved automation “${automation.name}” (L${automation.level}); it only runs as a test until switched on`, result: 'ok', level: automation.level });
  s = addFeed(s, 'person', `${persona.name} wrote a new automation: “${automation.name}”. It only runs as a test until someone switches it on.`, undefined, persona.id);
  return result(s, [{ type: EV.automationCreated, personaId: persona.id, role: persona.role, data: { mode: automation.mode, level: automation.level } }], {
    tone: 'good',
    title: 'Automation saved',
    body: 'Test it once to see what it would do, then switch it on.',
  });
}

export function setAutomationStatus(state: SimState, persona: Persona, id: string, status: AutomationStatus): ActionResult {
  const a = state.automations.find((x) => x.id === id);
  if (!a || a.status === status) return result(state);
  if (status === 'paused') {
    if (!canPause(state.perms, persona.role, persona.id, a)) return deny(state, persona, `Tried to pause “${a.name}”`, 'The owner, or anyone who can pause an agent, can pause an automation.');
  } else if (status === 'on') {
    const rights = createRights(state.perms, persona.role, a.mode, a.level, a.env);
    if (!rights.ok) return deny(state, persona, `Tried to switch on “${a.name}”`, rights.reason);
    if (!hasDryRun(a)) return deny(state, persona, `Tried to switch on “${a.name}”`, 'Test it once first, so you see exactly what it would do.');
    const ready = agentReady(state, a.agentId);
    if (!ready.ok) return deny(state, persona, `Tried to switch on “${a.name}”`, ready.reason);
  } else {
    return result(state);
  }
  let s: SimState = { ...state, automations: state.automations.map((x) => (x.id === id ? { ...x, status } : x)) };
  const verb = status === 'on' ? 'Switched on' : 'Paused';
  s = addAudit(s, { actor: persona.id, actorKind: 'person', role: persona.role, action: `${verb} automation “${a.name}”`, result: 'ok', level: a.level });
  s = addFeed(s, 'person', `${persona.name} ${verb.toLowerCase()} the automation “${a.name}”.`, undefined, persona.id);
  return result(s, [{ type: EV.automationStatus, personaId: persona.id, role: persona.role, data: { status } }], {
    tone: status === 'on' ? 'good' : 'info',
    title: status === 'on' ? 'Automation on' : 'Automation paused',
    body: status === 'on' ? 'Flight Control now watches for it. Every run lands in the black box.' : 'Nothing runs until someone switches it on again. Its history is kept.',
  });
}

function tellText(a: Automation): string {
  if (!a.tell.length) return '';
  const who = listJoin(a.tell.map(roleWord));
  return ` ${who[0].toUpperCase()}${who.slice(1)} told on Google Chat${a.undo ? ', with an Undo' : ''}.`;
}

function runText(a: Automation, agentName: string, scope: string, kind: AutomationRun['result']): string {
  if (kind === 'would') {
    const how = a.mode === 'ask' ? `prepared it and asked for a yes (L${a.level})` : a.actionDone;
    return `Test (${scope}): ${agentName} would have ${how}. Nothing was changed.`;
  }
  if (kind === 'skipped') return `Skipped (${scope}): it already ran ${a.maxPerDay} time${a.maxPerDay === 1 ? '' : 's'} today, its daily cap. The owner was told.`;
  if (kind === 'asked') return `${a.triggerLabel} (${scope}). ${agentName} got it ready and asked for a yes (L${a.level}); it waits in the approvals list.${tellText(a)}`;
  return `${a.triggerLabel} (${scope}). ${agentName} ${a.actionDone}.${tellText(a)}`;
}

/**
 * One run of an automation, by hand ("Try it") or when its trigger fires.
 * Trial: a test (dry run). On: a real run (or a command request in "ask" mode). Paused: nothing.
 */
export function fireAutomation(state: SimState, id: string, persona?: Persona): ActionResult {
  const a = state.automations.find((x) => x.id === id);
  if (!a) return result(state);
  if (persona && !can(state.perms, persona.role, 'automations.manage')) return deny(state, persona, `Tried to run automation “${a.name}”`, 'Only people who can create automations can run one by hand.');
  if (a.status === 'paused') return result(state, [], { tone: 'info', title: 'Paused', body: 'Switch it on first.' });
  const agentName = a.agentId === 'fc' ? 'Flight Control' : `the ${state.agents.find((x) => x.id === a.agentId)?.name ?? a.agentId} agent`;
  const scope = a.scope;
  const dry = a.status === 'trial';
  const capped = !dry && runsToday(a, state.now) >= a.maxPerDay;
  const acts = agentActsNow(state, a.agentId);
  const blocked = !dry && !capped && !acts.ok;
  const kind: AutomationRun['result'] = dry ? 'would' : capped || blocked ? 'skipped' : a.mode === 'ask' ? 'asked' : 'done';
  const text = blocked ? `Skipped (${scope}): ${acts.reason}. Nothing was changed; the owner was told.` : runText(a, agentName, scope, kind);
  const { id: runId, state: s0 } = nextId(state, 'run');
  const run: AutomationRun = { id: runId, at: state.now, dry, result: kind, text, by: persona?.id };
  let s: SimState = {
    ...s0,
    automations: s0.automations.map((x) => (x.id === id ? { ...x, dryRunAt: dry ? x.dryRunAt ?? state.now : x.dryRunAt, runs: [run, ...x.runs].slice(0, 20) } : x)),
  };
  if (kind === 'asked' && a.commandId) s = askFor(s, a);
  const actor = kind === 'done' && a.agentId !== 'fc' ? a.agentId : 'fc';
  s = addAudit(s, {
    actor,
    actorKind: actor === 'fc' ? 'system' : 'agent',
    action: `Automation “${a.name}”: ${dry ? 'test' : kind}`,
    target: scope,
    level: a.level,
    result: kind === 'skipped' ? 'blocked' : kind === 'asked' ? 'pending' : 'ok',
    detail: run.text,
  });
  s = addFeed(s, kind === 'skipped' ? 'warn' : dry ? 'system' : kind === 'done' ? 'good' : 'agent', `Automation “${a.name}”: ${run.text}`, undefined, actor);
  const events = persona ? [{ type: EV.automationTested, personaId: persona.id, role: persona.role, data: { dry } }] : [];
  const toast = persona
    ? { tone: kind === 'skipped' ? ('warn' as const) : ('good' as const), title: dry ? 'Test done' : kind === 'asked' ? 'Ready and waiting for a yes' : blocked ? 'Agent can’t act now' : kind === 'skipped' ? 'Daily cap reached' : 'Automation ran', body: run.text }
    : undefined;
  return result(s, events, toast);
}

/** "Get it ready, then ask": a command request lands in the approvals list of the level's approver. */
function askFor(state: SimState, a: Automation): SimState {
  const { id, state: s } = nextId(state, 'cr');
  const factors = a.factors;
  const cr: CommandRequest = {
    id,
    commandId: a.commandId ?? 'unknown',
    detail: `${a.actionLabel} · ${a.scope} (automation “${a.name}”)`,
    askedBy: a.agentId,
    askedAt: s.now,
    factors,
    level: a.level,
    needs: approversFor(a.level, factors),
    approvals: [],
    status: 'pending',
    dueBy: addWorkingHours(s.now, LEVEL_SLA_WORKING_HOURS[a.level] || 4),
  };
  return { ...s, commandRequests: [cr, ...s.commandRequests] };
}

/** Clock triggers: fire every automation whose hour the clock just passed (on, or trial as a test). */
export function fireScheduledAutomations(state: SimState, before: number, now: number): SimState {
  let s = state;
  for (const a of state.automations) {
    if (a.status === 'paused' || !clockFires(a.atHour, before, now)) continue;
    s = fireAutomation(s, a.id).state;
  }
  return s;
}
