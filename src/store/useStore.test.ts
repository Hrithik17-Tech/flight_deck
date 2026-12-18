import { beforeEach, describe, expect, it } from 'vitest';
import { buildScenario } from '../data/scenario';
import { personaById } from '../data/people';
import { EV } from '../domain/missions';
import { HOUR } from '../domain/time';
import { actionableCount, inboxFor, kpis, namesOf, waitingOn } from './selectors';
import { useStore } from './useStore';

function reset(personaId = 'rohan') {
  useStore.setState({
    sim: buildScenario('pilot'),
    personaId,
    seatLock: null,
    missionsDone: [],
    celebrations: [],
    toasts: [],
    nightReportOpen: false,
    clock: { playing: true, perSecond: 1 },
  });
}

const A = () => useStore.getState().actions;
const S = () => useStore.getState();

describe('store actions run as the current persona', () => {
  beforeEach(() => reset());

  it('switches persona and ignores unknown ids', () => {
    A().setPersona('kabir');
    expect(S().personaId).toBe('kabir');
    A().setPersona('nobody');
    expect(S().personaId).toBe('kabir');
  });

  it('a gate decision moves the request and completes the mission with a celebration', () => {
    A().decideGate('r-1051', 'Open it');
    const r = S().sim.requests.find((x) => x.id === 'r-1051')!;
    expect(r.stepId).not.toBe('h1');
    expect(S().missionsDone).toContain('m-po-triage');
    expect(S().celebrations[0]?.id).toBe('m-po-triage');
    expect(S().toasts.length).toBeGreaterThan(0);
    A().dismissCelebration();
    expect(S().celebrations).toHaveLength(0);
    A().dismissToast(S().toasts[0].id);
  });

  it('the wrong role gets a toast and no state change', () => {
    A().setPersona('kabir');
    A().decideGate('r-1051', 'Open it');
    expect(S().sim.requests.find((x) => x.id === 'r-1051')!.stepId).toBe('h1');
    expect(S().toasts[S().toasts.length - 1]?.tone).toBe('warn');
  });

  it('capture returns the new id; picks and builds flow through', () => {
    A().setPersona('asha');
    const id = A().capture({ text: '1) holiday calendar 2) a new exam timetable widget', channel: 'gchat', priority: 'normal', projects: ['lms_portal'] });
    expect(id).toBeDefined();
    const req = S().sim.requests.find((r) => r.id === id)!;
    A().pickItems(id!, req.candidates!.map((c) => c.id));
    expect(S().missionsDone).toEqual(expect.arrayContaining(['m-req-capture', 'm-req-pick']));
    A().setPersona('kabir');
    A().agentBuild('r-1036');
    A().confirmBuild('r-1036');
    expect(S().missionsDone).toContain('m-dev-build');
    A().buildMyself('r-1036');
    A().answerQuestion('r-1047', 'Active leads only');
    A().nudge('r-1047');
  });

  it('QA tests, holds and item switches; L4 keys', () => {
    A().setPersona('ishita');
    A().agentTest('r-1033', 'smoke');
    expect(S().missionsDone).toContain('m-qa-test');
    A().setPersona('rohan');
    A().hold('r-1042');
    A().resume('r-1042');
    A().setPipeline('r-1042', false);
    expect(S().sim.requests.find((r) => r.id === 'r-1042')!.pipelineOn).toBe(false);
    A().setPersona('rajiv');
    A().signCommand('cr-l4', true);
    expect(S().missionsDone).toContain('m-hot-l4');
    A().setPersona('meera');
    A().signCommand('cr-l4', true);
    expect(S().missionsDone).toContain('m-cloud-key');
    expect(S().sim.commandRequests.find((c) => c.id === 'cr-l4')!.status).toBe('approved');
  });

  it('money, crew, controls and memory actions', () => {
    A().setPersona('neha');
    A().setDeptBudget('ops', 8000);
    A().setBudgetPolicy('ops', 'soft_limit');
    A().setRequestCap('ops', 900);
    A().setOrgCap(50000);
    A().decideTopUp('admissions', true);
    A().requestTopUp('hr', 500);
    expect(S().missionsDone).toEqual(expect.arrayContaining(['m-fin-budget', 'm-fin-topup']));
    A().setPersona('sam');
    A().setAgentCeiling('coding', 800, 120);
    expect(A().shareSubagent('hidden-test-writer', 'coding')).toBe(false);
    expect(S().missionsDone).toContain('m-admin-share');
    expect(A().shareSubagent('plain-writer', 'testing')).toBe(true);
    A().unshareSubagent('plain-writer', 'testing');
    const base = S().sim.agents[0];
    expect(A().addAgent({ ...base, id: 'demo-new', name: 'Demo', source: 'built', status: 'draft' }, [])).toBe(true);
    A().updateAgent('demo-new', { mission: 'A changed mission for the demo agent.' });
    expect(A().addSubagent({ ...S().sim.subagents[0], id: 'demo-sub', name: 'Demo sub' })).toBe(true);
    A().setAgentStatus('coding', 'paused');
    A().setRolePermission('qa', 'request.hold', true);
    A().setPersona('vikram');
    A().toggleSwitch('fees_api', 'rollback_smoke', 'master', true);
    expect(S().missionsDone).toContain('m-mgr-switch');
    A().setPersona('farah');
    A().decideLesson('les-1', true);
    A().decideTableCard('users', true);
    expect(S().missionsDone).toContain('m-tl-lesson');
  });

  it('UI events complete "everyone" missions', () => {
    A().emit({ type: EV.atlasQuery, data: { q: 'who_writes' } });
    A().emit({ type: EV.harmonyPlayed });
    expect(S().missionsDone).toEqual(expect.arrayContaining(['m-all-atlas', 'm-all-harmony']));
  });
});

describe('clock', () => {
  beforeEach(() => reset());

  it('advances demo minutes while playing, not while paused', () => {
    const t0 = S().sim.now;
    A().advanceReal(2);
    expect(S().sim.now).toBe(t0 + 2 * 60_000);
    A().pause();
    A().advanceReal(5);
    expect(S().sim.now).toBe(t0 + 2 * 60_000);
    A().play();
    A().setSpeed(10);
    A().advanceReal(1);
    expect(S().sim.now).toBe(t0 + 12 * 60_000);
  });

  it('skip the night fast-forwards to 9 AM, opens the report and completes the mission', () => {
    A().skipNight();
    const target = S().clock.fastForwardTo!;
    expect(target).toBeGreaterThan(S().sim.now);
    for (let i = 0; i < 400 && S().clock.fastForwardTo; i += 1) A().advanceReal(1);
    expect(S().sim.now).toBe(target);
    expect(S().nightReportOpen).toBe(true);
    expect(S().missionsDone).toContain('m-all-night');
    A().dismissNightReport();
    expect(S().nightReportOpen).toBe(false);
    A().jumpHours(1);
    expect(S().sim.now).toBe(target + HOUR);
  });

  it('era switch and reset rebuild the scenario', () => {
    A().setEra('scale');
    expect(S().sim.era).toBe('scale');
    A().setTheme('night');
    A().setDepth('expert');
    A().setReduceMotion(true);
    expect(S().prefs).toMatchObject({ theme: 'night', depth: 'expert', reduceMotion: true });
    A().resetDemo();
    expect(S().sim.era).toBe('scale');
    expect(S().missionsDone).toHaveLength(0);
  });
});

describe('selectors', () => {
  it('inbox, waiting-on words, names and KPIs', () => {
    const sim = buildScenario('pilot');
    const kabir = personaById('kabir')!;
    const items = inboxFor(sim, kabir);
    expect(items.some((i) => i.kind === 'question')).toBe(true);
    expect(items.some((i) => i.kind === 'gate' && !i.canAct && i.blockedReason?.includes('built'))).toBe(true);
    expect(actionableCount(sim, kabir)).toBe(items.filter((i) => i.canAct).length);
    expect(inboxFor(sim, personaById('neha')!).some((i) => i.kind === 'topup')).toBe(true);
    expect(inboxFor(sim, personaById('farah')!).some((i) => i.kind === 'lesson')).toBe(true);
    const names = namesOf(sim);
    expect(names.fc).toBe('Flight Control');
    expect(names.intake).toBe('Intake agent');
    const w = waitingOn(sim.requests.find((r) => r.id === 'r-1042')!, names);
    expect(w.who).toBe('person');
    expect(w.text).toContain('H2');
    const k = kpis(sim);
    expect(k.open).toBeGreaterThan(10);
    expect(k.atGates).toBeGreaterThan(5);
    expect(k.spentMTD).toBeGreaterThan(0);
  });
});

describe('the seat sign-in holds you in', () => {
  beforeEach(() => reset());

  it('puts a signed-in account in its seat and refuses every other seat', () => {
    A().lockSeat('farah');
    expect(S()).toMatchObject({ personaId: 'farah', seatLock: 'farah' });
    A().setPersona('sam');
    expect(S().personaId).toBe('farah');
    A().setPersona('farah');
    expect(S().personaId).toBe('farah');
  });

  it('frees the seat for the super admin, and ignores an unknown seat', () => {
    A().lockSeat('farah');
    A().lockSeat('nobody');
    expect(S().seatLock).toBe('farah');
    A().lockSeat(null);
    A().setPersona('sam');
    expect(S()).toMatchObject({ personaId: 'sam', seatLock: null });
  });
});
