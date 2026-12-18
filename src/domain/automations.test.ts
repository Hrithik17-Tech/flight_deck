import { describe, expect, it } from 'vitest';
import { ACTIONS, AUTOMATION_CATALOG, actionById, seedAutomations, TRIGGERS } from '../data/automations';
import { NPC_FOR_ROLE, personaById } from '../data/people';
import { buildScenario } from '../data/scenario';
import { askLevel, automationStage, clockFires, createRights, modesFor, runsToday, sentence, STAGE_LABEL } from './automations';
import { createAutomation, fireAutomation, setAutomationStatus, type AutomationDraft } from './engine/automations';
import { advanceTo } from './engine/tick';
import { DEFAULT_PERMISSIONS } from './roles';
import { HOUR, istTime } from './time';
import type { Persona } from './types';

const perms = DEFAULT_PERMISSIONS;
const who = (id: string): Persona => personaById(id)!;
const act = (id: string) => actionById(id)!;

describe('levels for automated actions', () => {
  it('lets the environment set where a rollback runs', () => {
    expect(askLevel(act('rollback'), 'uat')).toBe(2);
    expect(askLevel(act('rollback'), 'master')).toBe(3);
  });

  it('offers do-and-tell only for switchable actions', () => {
    expect(modesFor(act('rollback'), 'master').map((m) => m.mode)).toEqual(['do_tell', 'ask']);
    expect(modesFor(act('promote_uat'), 'any').map((m) => m.mode)).toEqual(['ask']);
    expect(modesFor(act('notify'), 'any')).toEqual([expect.objectContaining({ mode: 'do', level: 0 })]);
  });

  it('never automates an owner-key action', () => {
    for (const id of ['delete_data', 'skip_gate', 'bulk_message']) expect(modesFor(act(id), 'any')).toEqual([]);
  });

  it('keeps every action tied to an agent and every catalogue action to a real command', () => {
    for (const a of ACTIONS) {
      expect(a.agentId).toBeTruthy();
      if (a.agentId !== 'fc') expect(a.commandId).toBeTruthy();
    }
  });
});

describe('who may create what', () => {
  it('keeps automations away from people who do not run the pipeline', () => {
    for (const role of ['requester', 'product_owner', 'finance'] as const) {
      expect(createRights(perms, role, 'do', 0, 'any').ok).toBe(false);
    }
  });

  it('needs the environment switch to say yes in advance', () => {
    expect(createRights(perms, 'tech_lead', 'do_tell', 1, 'uat').ok).toBe(true);
    expect(createRights(perms, 'tech_lead', 'do_tell', 1, 'master').ok).toBe(false);
    expect(createRights(perms, 'manager', 'do_tell', 1, 'master').ok).toBe(true);
    expect(createRights(perms, 'qa', 'do_tell', 1, 'dev').needs).toBe('switches.nonProd');
  });

  it('lets anyone who creates automations set up an ask-first one, because the approver still says yes', () => {
    expect(createRights(perms, 'developer', 'ask', 3, 'master').ok).toBe(true);
  });

  it('refuses L4 for everybody, even the Head of Technology', () => {
    expect(createRights(perms, 'head_of_tech', 'ask', 4, 'master').ok).toBe(false);
  });
});

describe('the clock trigger', () => {
  it('fires when the clock passes the hour, once', () => {
    const midnight = istTime(2027, 1, 19, 0, 0);
    expect(clockFires(1, midnight, midnight + 2 * HOUR)).toBe(true);
    expect(clockFires(1, midnight + 2 * HOUR, midnight + 3 * HOUR)).toBe(false);
    expect(clockFires(undefined, midnight, midnight + 5 * HOUR)).toBe(false);
  });
});

describe('the sentence people read', () => {
  it('says who does what, in one line', () => {
    const line = sentence(TRIGGERS[1], act('rollback'), { mode: 'do_tell', level: 1, scope: 'Fees API · UAT', agentName: 'the AWS DevOps agent', tellNames: ['developer', 'QA'], undo: 'Redeploy that release' });
    expect(line).toBe('When the smoke test or /health fails after a deploy (Fees API · UAT), the AWS DevOps agent will roll back to the last good release, then tell developer and QA on Google Chat, with an Undo (redeploy that release).');
  });
});

describe('seeded automations', () => {
  it('only uses rights their owners really hold', () => {
    for (const a of seedAutomations(0)) {
      expect(createRights(perms, who(a.ownerId).role, a.mode, a.level, a.env).ok, a.id).toBe(true);
    }
  });
});

const draft = (over: Partial<AutomationDraft> = {}): AutomationDraft => ({
  name: 'Roll back dev when the smoke test fails',
  triggerId: 'smoke_failed',
  actionId: 'rollback',
  project: 'lms_portal',
  env: 'dev',
  mode: 'do_tell',
  tell: ['developer', 'qa'],
  maxPerDay: 2,
  ...over,
});

describe('the engine', () => {
  it('saves a new automation as a dry run, owned by its author', () => {
    const s0 = buildScenario('pilot');
    const out = createAutomation(s0, who('farah'), draft(), AUTOMATION_CATALOG);
    const a = out.state.automations[0];
    expect(a.status).toBe('trial');
    expect(a.ownerId).toBe('farah');
    expect(a.level).toBe(1);
    expect(a.scope).toBe('LMS portal · Development');
    expect(out.state.audit[0].action).toMatch(/Saved automation/);
    expect(s0.automations).not.toBe(out.state.automations);
  });

  it('refuses a production pre-approval from a tech lead', () => {
    const s0 = buildScenario('pilot');
    const out = createAutomation(s0, who('farah'), draft({ env: 'master' }), AUTOMATION_CATALOG);
    expect(out.state.automations).toHaveLength(s0.automations.length);
    expect(out.toast?.body).toMatch(/manager or the Head of Technology/);
  });

  it('refuses an action whose agent is not on the floor yet', () => {
    const s0 = buildScenario('pilot');
    const out = createAutomation(s0, who('farah'), draft({ actionId: 'dast', mode: 'ask', env: 'uat', triggerId: 'deployed' }), AUTOMATION_CATALOG);
    expect(out.toast?.body).toMatch(/joins in Phase 2/);
  });

  it('needs a test before it can be switched on, then runs for real', () => {
    const saved = createAutomation(buildScenario('pilot'), who('farah'), draft(), AUTOMATION_CATALOG);
    expect(saved.toast).toEqual(expect.objectContaining({ title: 'Automation saved', body: expect.stringMatching(/^Test it once/) }));
    let s = saved.state;
    const id = s.automations[0].id;
    expect(automationStage(s.automations[0])).toBe('fresh');
    expect(setAutomationStatus(s, who('farah'), id, 'on').toast?.body).toMatch(/test it once first/i);
    const tested = fireAutomation(s, id, who('farah'));
    expect(tested.toast?.title).toBe('Test done');
    s = tested.state;
    expect(s.automations[0].runs[0]).toEqual(expect.objectContaining({ dry: true, result: 'would', text: expect.stringMatching(/^Test \(.*Nothing was changed\.$/) }));
    expect(automationStage(s.automations[0])).toBe('tested');
    s = setAutomationStatus(s, who('farah'), id, 'on').state;
    expect(s.automations[0].status).toBe('on');
    expect(automationStage(s.automations[0])).toBe('on');
    s = fireAutomation(s, id, who('farah')).state;
    expect(s.automations[0].runs[0]).toEqual(expect.objectContaining({ dry: false, result: 'done' }));
  });

  it('stops at the daily cap', () => {
    let s = buildScenario('pilot');
    const id = 'auto-uat-rollback';
    s = { ...s, automations: s.automations.map((a) => (a.id === id ? { ...a, maxPerDay: 1, runs: [] } : a)) };
    s = fireAutomation(s, id).state;
    s = fireAutomation(s, id).state;
    const a = s.automations.find((x) => x.id === id)!;
    expect(a.runs.map((r) => r.result)).toEqual(['skipped', 'done']);
    expect(runsToday(a, s.now)).toBe(1);
  });

  it('puts an ask-first run in the approvals list at its level', () => {
    const s0 = buildScenario('pilot');
    const s = fireAutomation(s0, 'auto-prod-errors').state;
    expect(s.commandRequests).toHaveLength(s0.commandRequests.length + 1);
    expect(s.commandRequests[0]).toEqual(expect.objectContaining({ level: 3, askedBy: 'devops', status: 'pending' }));
    expect(s.commandRequests[0].needs).toEqual([['manager']]);
  });

  it('lets the owner or someone who can pause agents pause it, nobody else', () => {
    const s0 = buildScenario('pilot');
    expect(setAutomationStatus(s0, who('kabir'), 'auto-uat-rollback', 'paused').state.automations.find((a) => a.id === 'auto-uat-rollback')!.status).toBe('on');
    expect(setAutomationStatus(s0, who('imran'), 'auto-uat-rollback', 'paused').state.automations.find((a) => a.id === 'auto-uat-rollback')!.status).toBe('paused');
  });

  it('lets only people who create automations run one by hand', () => {
    const s0 = buildScenario('pilot');
    const out = fireAutomation(s0, 'auto-uat-rollback', who('asha'));
    expect(out.state.automations).toBe(s0.automations);
    expect(out.toast?.body).toMatch(/Only people who can create automations/);
  });

  it('skips a real run when the agent is paused, and changes nothing', () => {
    const s0 = buildScenario('pilot');
    const paused = { ...s0, agents: s0.agents.map((a) => (a.id === 'devops' ? { ...a, status: 'paused' as const } : a)) };
    const s = fireAutomation(paused, 'auto-prod-errors').state;
    expect(s.automations.find((a) => a.id === 'auto-prod-errors')!.runs[0]).toEqual(expect.objectContaining({ result: 'skipped' }));
    expect(s.commandRequests).toHaveLength(s0.commandRequests.length);
  });

  it('refuses a broken daily cap or an unknown project', () => {
    const s0 = buildScenario('pilot');
    expect(createAutomation(s0, who('farah'), draft({ maxPerDay: Number.NaN }), AUTOMATION_CATALOG).toast?.body).toMatch(/between 1 and 10/);
    expect(createAutomation(s0, who('farah'), draft({ project: 'no_such_app' }), AUTOMATION_CATALOG).toast?.body).toMatch(/Pick a project/);
  });

  it('keeps the dry-run proof after the history is trimmed', () => {
    let s = createAutomation(buildScenario('pilot'), who('farah'), draft(), AUTOMATION_CATALOG).state;
    const id = s.automations[0].id;
    s = fireAutomation(s, id, who('farah')).state;
    s = { ...s, automations: s.automations.map((a) => (a.id === id ? { ...a, runs: [] } : a)) };
    expect(setAutomationStatus(s, who('farah'), id, 'on').state.automations[0].status).toBe('on');
  });

  it('runs the nightly automation when the demo clock passes 1 AM', () => {
    const s0 = buildScenario('pilot');
    const before = s0.automations.find((a) => a.id === 'auto-nightly-rerun')!.runs.length;
    const s = advanceTo(s0, s0.now + 20 * HOUR, NPC_FOR_ROLE);
    expect(s.automations.find((a) => a.id === 'auto-nightly-rerun')!.runs.length).toBe(before + 1);
  });
});

describe('the words people see for an automation’s stage', () => {
  it('reads the same on every automations screen: not on yet, tested, on, paused', () => {
    expect(STAGE_LABEL).toEqual({ fresh: 'Not on yet', tested: 'Tested', on: 'On', paused: 'Paused' });
    expect(automationStage({ status: 'trial', runs: [] })).toBe('fresh');
    expect(automationStage({ status: 'trial', runs: [], dryRunAt: 1 })).toBe('tested');
    expect(automationStage({ status: 'paused', runs: [], dryRunAt: 1 })).toBe('paused');
  });
});
