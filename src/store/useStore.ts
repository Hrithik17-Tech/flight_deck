import { create } from 'zustand';
import { AUTOMATION_CATALOG } from '../data/automations';
import { DEFAULT_PERSONA_ID, NPC_FOR_ROLE, PLAYABLE, personaById } from '../data/people';
import { buildScenario } from '../data/scenario';
import * as A from '../domain/engine/actions';
import * as Auto from '../domain/engine/automations';
import { signCommand } from '../domain/engine/commandApprovals';
import * as C from '../domain/engine/config';
import { decideGate } from '../domain/engine/gates';
import { type ActionResult, type SimState, STATE_VERSION, type Toast } from '../domain/engine/state';
import { advanceTo, tick } from '../domain/engine/tick';
import { completedBy, EV, MISSIONS } from '../domain/missions';
import { HOUR, istDayStart, nextMorning } from '../domain/time';
import type {
  Agent,
  AgentStatus,
  AutomationStatus,
  BudgetPolicy,
  DeptId,
  Depth,
  DomainEvent,
  Env,
  Era,
  Mission,
  Permission,
  Persona,
  Prefs,
  Role,
  Subagent,
  ThemePref,
} from '../domain/types';
import { KEYS, readJson, removeKey, throttle, writeJson } from './persist';
import { namesOf } from './selectors';

/** Demo speeds in demo-minutes per real second. */
export const SPEEDS = [
  { id: 'live', label: 'Live', perSecond: 1 },
  { id: 'fast', label: 'Fast', perSecond: 10 },
  { id: 'faster', label: 'Faster', perSecond: 60 },
] as const;

const FAST_FORWARD_PER_SECOND = 180;

export interface ToastItem extends Toast {
  id: number;
}

interface SessionSave {
  version: number;
  sim: SimState;
  personaId: string;
  missionsDone: string[];
}

export interface ClockState {
  playing: boolean;
  perSecond: number;
  fastForwardTo?: number;
}

export interface StoreActions {
  // session
  /** Sit in another seat. Ignored while the seat is locked by sign-in. */
  setPersona: (id: string) => void;
  /** Sign-in holds a normal account in its own seat (id); null frees it (super admin, or signed out). */
  lockSeat: (id: string | null) => void;
  setEra: (era: Era) => void;
  resetDemo: () => void;
  setTheme: (t: ThemePref) => void;
  setDepth: (d: Depth) => void;
  setReduceMotion: (on: boolean) => void;
  setSidebar: (open: boolean) => void;
  setTechOpen: (open: boolean) => void;
  // clock
  play: () => void;
  pause: () => void;
  setSpeed: (perSecond: number) => void;
  advanceReal: (seconds: number) => void;
  skipNight: () => void;
  jumpHours: (hours: number) => void;
  // notifications
  toast: (t: Toast) => void;
  dismissToast: (id: number) => void;
  dismissCelebration: () => void;
  dismissNightReport: () => void;
  /** UI-only events (atlas query, harmony played, artifact viewed, audit filtered…). */
  emit: (e: Omit<DomainEvent, 'personaId' | 'role'>) => void;
  // requests
  capture: (input: A.CaptureInput) => string | undefined;
  pickItems: (requestId: string, pickedIds: string[]) => void;
  decideGate: (requestId: string, choice: string, note?: string) => void;
  answerQuestion: (requestId: string, answer: string) => void;
  agentBuild: (requestId: string) => void;
  confirmBuild: (requestId: string) => void;
  buildMyself: (requestId: string) => void;
  agentTest: (requestId: string, scope: 'smoke' | 'load' | 'all') => void;
  hold: (requestId: string) => void;
  resume: (requestId: string) => void;
  setPipeline: (requestId: string, on: boolean) => void;
  nudge: (requestId: string) => void;
  signCommand: (crId: string, approve: boolean) => void;
  // money
  setDeptBudget: (dept: DeptId, monthly: number) => void;
  setBudgetPolicy: (dept: DeptId, policy: BudgetPolicy) => void;
  setRequestCap: (dept: DeptId, cap: number) => void;
  setOrgCap: (cap: number) => void;
  requestTopUp: (dept: DeptId, amount: number) => void;
  decideTopUp: (dept: DeptId, approve: boolean) => void;
  setAgentCeiling: (agentId: string, dailyCeiling: number, perJobCap?: number) => void;
  // crew
  setAgentStatus: (agentId: string, status: AgentStatus) => void;
  addAgent: (agent: Agent, newSubs: Subagent[]) => boolean;
  updateAgent: (agentId: string, patch: Partial<Agent>) => void;
  shareSubagent: (subId: string, agentId: string) => boolean;
  unshareSubagent: (subId: string, agentId: string) => void;
  addSubagent: (sub: Subagent) => boolean;
  // controls and memory
  toggleSwitch: (project: string, fixId: string, env: Env, on: boolean) => void;
  setRolePermission: (role: Role, permission: Permission, on: boolean) => void;
  // automations
  createAutomation: (draft: Auto.AutomationDraft) => boolean;
  setAutomationStatus: (id: string, status: AutomationStatus) => void;
  tryAutomation: (id: string) => void;
  decideLesson: (lessonId: string, approve: boolean) => void;
  decideTableCard: (table: string, approve: boolean) => void;
}

export interface AppState {
  sim: SimState;
  personaId: string;
  /** The seat sign-in holds this person in, or null when they may switch (the super admin). */
  seatLock: string | null;
  prefs: Prefs;
  clock: ClockState;
  missionsDone: string[];
  toasts: ToastItem[];
  celebrations: Mission[];
  nightReportOpen: boolean;
  actions: StoreActions;
}

const DEFAULT_PREFS: Prefs = { theme: 'auto', depth: 'simple', reduceMotion: false, soundOn: false, sidebar: true, techOpen: true };

function loadSession(): SessionSave | null {
  const s = readJson<SessionSave>(KEYS.session);
  if (!s || s.version !== STATE_VERSION || !s.sim || s.sim.version !== STATE_VERSION) return null;
  return s;
}

function loadPrefs(): Prefs {
  return { ...DEFAULT_PREFS, ...(readJson<Partial<Prefs>>(KEYS.prefs) ?? {}) };
}

let toastSeq = 0;

const ERA_IDS: Era[] = ['pilot', 'scale', 'company', 'unified'];

/**
 * Link options for demos and screenshots, eg ?as=kabir&era=scale&theme=night&depth=expert&reset=1.
 * Read once at start-up.
 */
function linkOptions(): { as?: string; era?: Era; theme?: ThemePref; depth?: Depth; reset: boolean; motion?: 'reduced' } {
  if (typeof window === 'undefined') return { reset: false };
  const q = new URLSearchParams(window.location.search);
  const era = q.get('era') as Era | null;
  const theme = q.get('theme') as ThemePref | null;
  const depth = q.get('depth') as Depth | null;
  return {
    as: q.get('as') ?? undefined,
    era: era && ERA_IDS.includes(era) ? era : undefined,
    theme: theme && ['day', 'night', 'auto'].includes(theme) ? theme : undefined,
    depth: depth && ['simple', 'expert'].includes(depth) ? depth : undefined,
    reset: q.get('reset') === '1',
    motion: q.get('motion') === 'reduced' ? 'reduced' : undefined,
  };
}

export const useStore = create<AppState>()((set, get) => {
  const link = linkOptions();
  const fromStorage = typeof window !== 'undefined' && !link.reset ? loadSession() : null;
  const saved = fromStorage && (!link.era || fromStorage.sim.era === link.era) ? fromStorage : null;

  const me = (): Persona => personaById(get().personaId) ?? PLAYABLE[0];

  /** Run a domain action as the current persona: apply state, toasts and mission events. */
  function run(fn: (sim: SimState, persona: Persona, names: Record<string, string>) => ActionResult): ActionResult {
    const { sim } = get();
    const out = fn(sim, me(), namesOf(sim));
    set({ sim: out.state });
    if (out.toast) pushToast(out.toast);
    out.events.forEach(applyEvent);
    return out;
  }

  function pushToast(t: Toast): void {
    toastSeq += 1;
    const item: ToastItem = { ...t, id: toastSeq };
    set((s) => ({ toasts: [...s.toasts, item].slice(-4) }));
  }

  function applyEvent(e: DomainEvent): void {
    const { missionsDone } = get();
    const done = completedBy(MISSIONS, missionsDone, e);
    if (!done.length) return;
    set((s) => ({ missionsDone: [...s.missionsDone, ...done.map((m) => m.id)], celebrations: [...s.celebrations, ...done] }));
  }

  const initialSim = saved?.sim ?? buildScenario(link.era ?? 'pilot');
  const basePrefs = typeof window !== 'undefined' ? loadPrefs() : DEFAULT_PREFS;
  const prefs: Prefs = {
    ...basePrefs,
    theme: link.theme ?? basePrefs.theme,
    depth: link.depth ?? basePrefs.depth,
    reduceMotion: link.motion === 'reduced' ? true : basePrefs.reduceMotion,
  };
  const linkPersona = link.as && personaById(link.as) ? link.as : undefined;

  return {
    sim: initialSim,
    personaId: linkPersona ?? saved?.personaId ?? DEFAULT_PERSONA_ID,
    seatLock: null,
    prefs,
    clock: { playing: true, perSecond: SPEEDS[0].perSecond },
    missionsDone: saved?.missionsDone ?? [],
    toasts: [],
    celebrations: [],
    nightReportOpen: false,
    actions: {
      setPersona: (id) => {
        const { seatLock } = get();
        if (!personaById(id) || (seatLock !== null && id !== seatLock)) return;
        set({ personaId: id });
      },
      lockSeat: (id) => {
        if (id !== null && !personaById(id)) return;
        set(id === null ? { seatLock: null } : { seatLock: id, personaId: id });
      },
      setEra: (era) => {
        set({ sim: buildScenario(era), clock: { ...get().clock, fastForwardTo: undefined } });
        applyEvent({ type: EV.eraChanged, data: { era }, role: me().role, personaId: me().id });
        pushToast({ tone: 'info', title: 'Time machine', body: 'The floor now shows this phase of the roadmap.' });
      },
      resetDemo: () => {
        removeKey(KEYS.session);
        set({ sim: buildScenario(get().sim.era), missionsDone: [], celebrations: [], toasts: [], nightReportOpen: false, clock: { playing: true, perSecond: SPEEDS[0].perSecond } });
        pushToast({ tone: 'good', title: 'Demo reset', body: 'Back to the start of the scenario. Missions cleared.' });
      },
      setTheme: (theme) => {
        const prefs = { ...get().prefs, theme };
        set({ prefs });
        writeJson(KEYS.prefs, prefs);
      },
      setDepth: (depth) => {
        if (depth === get().prefs.depth) return;
        const prefs = { ...get().prefs, depth };
        set({ prefs });
        writeJson(KEYS.prefs, prefs);
        pushToast(
          depth === 'expert'
            ? { tone: 'info', title: 'Expert view', body: 'Everything is open: “Under the hood” on every screen, gate and level codes, IDs, readbacks, SQL, models and the live floor.' }
            : { tone: 'info', title: 'Simple view', body: 'Plain words and only what you need: a short guide on each page, extra detail folded away, tech one click away.' },
        );
      },
      setSidebar: (sidebar) => {
        const prefs = { ...get().prefs, sidebar };
        set({ prefs });
        writeJson(KEYS.prefs, prefs);
      },
      setTechOpen: (techOpen) => {
        const prefs = { ...get().prefs, techOpen };
        set({ prefs });
        writeJson(KEYS.prefs, prefs);
      },
      setReduceMotion: (reduceMotion) => {
        const prefs = { ...get().prefs, reduceMotion };
        set({ prefs });
        writeJson(KEYS.prefs, prefs);
      },

      play: () => set((s) => ({ clock: { ...s.clock, playing: true } })),
      pause: () => set((s) => ({ clock: { ...s.clock, playing: false, fastForwardTo: undefined } })),
      setSpeed: (perSecond) => set((s) => ({ clock: { ...s.clock, perSecond, playing: true } })),
      advanceReal: (seconds) => {
        const { clock, sim } = get();
        if (clock.fastForwardTo) {
          const target = clock.fastForwardTo;
          const step = Math.max(1, Math.round(FAST_FORWARD_PER_SECOND * seconds));
          const next = Math.min(target, sim.now + step * 60_000);
          const after = advanceTo(sim, next, NPC_FOR_ROLE);
          if (next >= target) {
            set({ sim: after, clock: { ...clock, fastForwardTo: undefined }, nightReportOpen: Boolean(after.nightReport) });
            applyEvent({ type: EV.nightSkipped, role: me().role, personaId: me().id });
          } else {
            set({ sim: after });
          }
          return;
        }
        if (!clock.playing) return;
        const minutes = clock.perSecond * seconds;
        const before = sim.nightReport;
        const after = tick(sim, minutes, NPC_FOR_ROLE);
        set({ sim: after, nightReportOpen: get().nightReportOpen || (after.nightReport !== before && Boolean(after.nightReport)) });
      },
      skipNight: () => {
        const { sim } = get();
        const evening = istDayStart(sim.now) + 18 * HOUR;
        const target = nextMorning(Math.max(sim.now, evening));
        set((s) => ({ clock: { ...s.clock, fastForwardTo: target } }));
      },
      jumpHours: (hours) => {
        const { sim } = get();
        set({ sim: advanceTo(sim, sim.now + hours * HOUR, NPC_FOR_ROLE) });
      },

      toast: (t) => pushToast(t),
      dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
      dismissCelebration: () => set((s) => ({ celebrations: s.celebrations.slice(1) })),
      dismissNightReport: () => set({ nightReportOpen: false }),
      emit: (e) => applyEvent({ ...e, role: me().role, personaId: me().id }),

      capture: (input) => {
        const out = run((s, p) => A.captureMessage(s, p, input));
        return out.events.find((e) => e.type === EV.captureSubmitted)?.requestId;
      },
      pickItems: (requestId, pickedIds) => void run((s, p) => A.pickItems(s, requestId, p, pickedIds)),
      decideGate: (requestId, choice, note) => void run((s, p, n) => decideGate(s, requestId, p, choice, note, n)),
      answerQuestion: (requestId, answer) => void run((s, p) => A.answerAgentQuestion(s, requestId, p, answer)),
      agentBuild: (requestId) => void run((s, p) => A.agentBuild(s, requestId, p)),
      confirmBuild: (requestId) => void run((s, p) => A.confirmBuild(s, requestId, p)),
      buildMyself: (requestId) => void run((s, p) => A.buildMyself(s, requestId, p)),
      agentTest: (requestId, scope) => void run((s, p) => A.agentTest(s, requestId, p, scope)),
      hold: (requestId) => void run((s, p) => A.holdRequest(s, requestId, p)),
      resume: (requestId) => void run((s, p) => A.resumeRequest(s, requestId, p)),
      setPipeline: (requestId, on) => void run((s, p) => A.setPipeline(s, requestId, p, on)),
      nudge: (requestId) => void run((s) => A.nudge(s, requestId)),
      signCommand: (crId, approve) =>
        void run((s, p) => {
          const cr = s.commandRequests.find((c) => c.id === crId);
          return signCommand(s, crId, p, approve, cr?.detail ?? crId);
        }),

      setDeptBudget: (dept, monthly) => void run((s, p) => C.setDeptBudget(s, p, dept, monthly)),
      setBudgetPolicy: (dept, policy) => void run((s, p) => C.setBudgetPolicy(s, p, dept, policy)),
      setRequestCap: (dept, cap) => void run((s, p) => C.setRequestCap(s, p, dept, cap)),
      setOrgCap: (cap) => void run((s, p) => C.setOrgCap(s, p, cap)),
      requestTopUp: (dept, amount) => void run((s, p) => C.requestTopUp(s, p, dept, amount)),
      decideTopUp: (dept, approve) => void run((s, p) => C.decideTopUp(s, p, dept, approve)),
      setAgentCeiling: (agentId, ceiling, perJob) => void run((s, p) => C.setAgentCeiling(s, p, agentId, ceiling, perJob)),

      setAgentStatus: (agentId, status) => void run((s, p) => C.setAgentStatus(s, p, agentId, status)),
      addAgent: (agent, newSubs) => run((s, p) => C.addAgent(s, p, agent, newSubs)).events.length > 0,
      updateAgent: (agentId, patch) => void run((s, p) => C.updateAgent(s, p, agentId, patch)),
      shareSubagent: (subId, agentId) => run((s, p) => C.shareSubagent(s, p, subId, agentId)).toast?.tone === 'good',
      unshareSubagent: (subId, agentId) => void run((s, p) => C.unshareSubagent(s, p, subId, agentId)),
      addSubagent: (sub) => run((s, p) => C.addSubagent(s, p, sub)).events.length > 0,

      toggleSwitch: (project, fixId, env, on) => void run((s, p) => C.toggleSwitch(s, p, project, fixId, env, on)),
      setRolePermission: (role, permission, on) => void run((s, p) => C.setRolePermission(s, p, role, permission, on)),
      decideLesson: (lessonId, approve) => void run((s, p) => C.decideLesson(s, p, lessonId, approve)),
      decideTableCard: (table, approve) => void run((s, p) => C.decideTableCard(s, p, table, approve)),

      createAutomation: (draft) => {
        const before = get().sim.automations.length;
        run((s, p) => Auto.createAutomation(s, p, draft, AUTOMATION_CATALOG));
        return get().sim.automations.length > before;
      },
      setAutomationStatus: (id, status) => void run((s, p) => Auto.setAutomationStatus(s, p, id, status)),
      tryAutomation: (id) => void run((s, p) => Auto.fireAutomation(s, id, p)),
    },
  };
});

// Save the session (sim, persona, missions) a few seconds after changes, never every tick.
if (typeof window !== 'undefined') {
  const save = throttle((s: AppState) => {
    const data: SessionSave = { version: STATE_VERSION, sim: s.sim, personaId: s.personaId, missionsDone: s.missionsDone };
    writeJson(KEYS.session, data);
  }, 4000);
  useStore.subscribe((s) => save(s));
}

export function currentPersona(): Persona {
  return personaById(useStore.getState().personaId) ?? PLAYABLE[0];
}
