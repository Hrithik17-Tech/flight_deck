import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MarketSignal } from '../../../domain/market';
import { boardTop, rankIdeas, STAGE_LABEL, type OpportunityStage, type RankedOpportunity, type ScoreInputs } from '../../../domain/opportunity';
import type { ApiResult } from '../../../integrations/api';
import {
  addSignal as addSignalApi,
  createIdea as createIdeaApi,
  deleteIdea,
  loadAutomations,
  loadBoard,
  pressAutomation,
  switchAutomation,
  moveIdea,
  parkIdea,
  runJob,
  runScan,
  scoreIdea,
  type AutomationId,
  type AutomationsView,
  type IdeaJob,
  type LiveIdea,
  type LiveRun,
  type NewIdeaInput,
  type NewSignalInput,
} from '../../../integrations/radarApi';
import { useActions } from '../../../store/hooks';
import { RADAR_RATES } from '../rates';
import { agentName, JOB_INFO, prependRun, replaceIdea } from './liveRadar';

export type LoadState = { status: 'loading' } | { status: 'ready' } | { status: 'failed'; reason: string };

export const SCAN_KEY = '#scan';
const CREATE_KEY = '#create';
const SIGNAL_KEY = '#signal';

export interface LiveRadar {
  load: LoadState;
  ideas: readonly LiveIdea[];
  signals: readonly MarketSignal[];
  runs: readonly LiveRun[];
  ranked: RankedOpportunity[];
  board: LiveIdea[];
  /** Card ids (and SCAN_KEY) with a call still out. */
  busy: ReadonlySet<string>;
  reload: () => void;
  move: (idea: LiveIdea, to: OpportunityStage) => void;
  park: (idea: LiveIdea, parked: boolean) => void;
  score: (idea: LiveIdea, score: ScoreInputs) => Promise<boolean>;
  create: (input: NewIdeaInput) => Promise<LiveIdea | null>;
  run: (idea: LiveIdea, job: IdeaJob) => void;
  scan: () => void;
  addSignal: (input: NewSignalInput) => Promise<boolean>;
  /** Deletes a card for good (with its runs and history). */
  remove: (idea: LiveIdea) => Promise<boolean>;
  /** The card-building automations; null until loaded, or when they could not be read. */
  automations: AutomationsView | null;
  /** Why the automations could not be read, if they could not. */
  automationsError: string | null;
  reloadAutomations: () => void;
  /** Test (dry) or run one: the Card Builder makes spotted cards on a real run. */
  pressAutomation: (id: AutomationId, dry: boolean) => void;
  switchAutomation: (id: AutomationId, on: boolean) => void;
  /** One-click use of all three automations, for Simple view. */
  autopilot: AutopilotState;
  /** On: tests any automation not tested yet, then switches all three on. Off: switches them off. */
  setAutopilot: (on: boolean) => void;
  /** Runs the three now, in order (news, then cards from news, then cards from TLE's apps). */
  runAll: () => void;
}

export interface AutopilotState {
  busy: boolean;
  /** What it is doing now, in plain words. */
  step?: string;
}

/** The order the automations run in, by hand or each morning. */
export const AUTOPILOT_ORDER: readonly AutomationId[] = ['news_signals', 'outside_cards', 'inside_cards'];
export const STEP_WORDS: Readonly<Record<AutomationId, string>> = {
  news_signals: 'Reading the news',
  outside_cards: 'Turning useful news into ideas',
  inside_cards: 'Looking for gaps in TLE’s own apps',
};
const AUTOPILOT_KEY = '#autopilot';

/** busy key for an automation's call. */
export const autoKey = (id: AutomationId): string => `#auto:${id}`;

/**
 * The live Radar: cards, signals and agent runs from FlightDeck's server. Every change is a server
 * call; the page shows the server's answer, never a guess. A card changed elsewhere (409 stale)
 * reloads the board so nothing is overwritten.
 */
export function useLiveRadar(): LiveRadar {
  const { toast } = useActions();
  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const [ideas, setIdeas] = useState<readonly LiveIdea[]>([]);
  const [signals, setSignals] = useState<readonly MarketSignal[]>([]);
  const [runs, setRuns] = useState<readonly LiveRun[]>([]);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [automations, setAutomations] = useState<AutomationsView | null>(null);
  const [automationsError, setAutomationsError] = useState<string | null>(null);
  const [autopilot, setAutopilotState] = useState<AutopilotState>({ busy: false });

  const reloadAutomations = useCallback(() => {
    setAutomationsError(null);
    void loadAutomations().then((r) => {
      if (!alive.current) return;
      if (r.ok) setAutomations(r.data);
      else setAutomationsError(r.message);
    });
  }, []);
  const alive = useRef(true);
  const loadSeq = useRef(0);

  const reload = useCallback(() => {
    const seq = ++loadSeq.current;
    setLoad((l) => (l.status === 'ready' ? l : { status: 'loading' }));
    void loadBoard().then((r) => {
      if (!alive.current || seq !== loadSeq.current) return;
      if (!r.ok) {
        setLoad({ status: 'failed', reason: r.message });
        return;
      }
      setIdeas(r.data.ideas);
      setSignals(r.data.signals);
      setRuns(r.data.runs);
      setLoad({ status: 'ready' });
    });
    reloadAutomations();
  }, [reloadAutomations]);

  useEffect(() => {
    alive.current = true;
    reload();
    return () => {
      alive.current = false;
    };
  }, [reload]);

  /** Kept in a ref too, so two quick clicks see the first claim at once. */
  const busyRef = useRef<ReadonlySet<string>>(new Set());
  const setBusyKeys = useCallback((next: ReadonlySet<string>) => {
    busyRef.current = next;
    setBusy(next);
  }, []);

  /** One call per key at a time; the key is freed whatever happens. */
  const withBusy = useCallback(
    async <T,>(key: string, fn: () => Promise<T>): Promise<T | undefined> => {
      if (busyRef.current.has(key)) return undefined;
      setBusyKeys(new Set([...busyRef.current, key]));
      try {
        return await fn();
      } finally {
        setBusyKeys(new Set([...busyRef.current].filter((k) => k !== key)));
      }
    },
    [setBusyKeys],
  );

  const refused = useCallback(
    (title: string, r: Extract<ApiResult<unknown>, { ok: false }>) => {
      toast({ tone: 'warn', title, body: r.message });
      if (r.code === 'stale') reload();
    },
    [toast, reload],
  );

  const applyIdea = useCallback(
    async (idea: LiveIdea, call: () => Promise<ApiResult<LiveIdea>>, done: (next: LiveIdea) => void, failTitle: string): Promise<boolean> => {
      const r = await withBusy(idea.id, call);
      if (!alive.current) return false;
      if (!r) {
        toast({ tone: 'info', title: 'Still working on this card', body: 'Wait for the agent to finish, then try again.' });
        return false;
      }
      if (!r.ok) {
        refused(failTitle, r);
        return false;
      }
      setIdeas((list) => replaceIdea(list, r.data));
      done(r.data);
      return true;
    },
    [withBusy, refused, toast],
  );

  const move = useCallback(
    (idea: LiveIdea, to: OpportunityStage) => {
      void applyIdea(idea, () => moveIdea(idea, to), (n) => toast({ tone: 'good', title: `${n.title}: ${STAGE_LABEL[to].toLowerCase()}`, body: to === 'board_pick' ? 'Saved. Next: file it as a FlightDeck request, so every gate applies.' : 'Saved.' }), 'Not moved');
    },
    [applyIdea, toast],
  );

  const park = useCallback(
    (idea: LiveIdea, parked: boolean) => {
      void applyIdea(idea, () => parkIdea(idea, parked), (n) => toast({ tone: 'info', title: parked ? `${n.title}: parked for next month` : `${n.title}: back on the list` }), 'Not changed');
    },
    [applyIdea, toast],
  );

  const score = useCallback(
    (idea: LiveIdea, s: ScoreInputs) => applyIdea(idea, () => scoreIdea(idea, s), (n) => toast({ tone: 'good', title: `${n.title}: score saved`, body: 'Your numbers replace the sample. The board ranks it with them now.' }), 'Score not saved'),
    [applyIdea, toast],
  );

  const create = useCallback(
    async (input: NewIdeaInput): Promise<LiveIdea | null> => {
      const r = await withBusy(CREATE_KEY, () => createIdeaApi(input));
      if (!r || !alive.current) return null;
      if (!r.ok) {
        toast({ tone: 'warn', title: 'Card not added', body: r.message });
        return null;
      }
      setIdeas((list) => replaceIdea(list, r.data));
      toast({ tone: 'good', title: `${r.data.title}: added as spotted`, body: 'Size it with Fit & Size, then set its score.' });
      return r.data;
    },
    [toast, withBusy],
  );

  const keepRun = useCallback(
    (r: ApiResult<LiveRun> | undefined, what: string) => {
      if (!r || !alive.current) return;
      if (!r.ok) {
        refused(`${what}: not run`, r);
        return;
      }
      setRuns((list) => prependRun(list, r.data));
      const who = agentName(r.data.agent);
      if (r.data.status === 'ok') toast({ tone: 'good', title: `${who} answered`, body: 'Saved with the card. A person decides what to do with it.' });
      else toast({ tone: 'warn', title: `${who} didn’t answer`, body: r.data.error });
    },
    [refused, toast],
  );

  const run = useCallback(
    (idea: LiveIdea, job: IdeaJob) => {
      void withBusy(idea.id, () => runJob(idea.id, job)).then((r) => keepRun(r, JOB_INFO[job].label));
    },
    [withBusy, keepRun],
  );

  const scan = useCallback(() => {
    void withBusy(SCAN_KEY, runScan).then((r) => keepRun(r, JOB_INFO.scan.label));
  }, [withBusy, keepRun]);

  const addSignal = useCallback(
    async (input: NewSignalInput): Promise<boolean> => {
      const r = await withBusy(SIGNAL_KEY, () => addSignalApi(input));
      if (!r || !alive.current) return false;
      if (!r.ok) {
        toast({ tone: 'warn', title: 'Signal not added', body: r.message });
        return false;
      }
      setSignals((list) => [r.data, ...list.filter((s) => s.id !== r.data.id)].sort((a, b) => b.at - a.at));
      toast({ tone: 'good', title: 'Signal added', body: 'Ask the Market Scout to read it with the others.' });
      return true;
    },
    [toast, withBusy],
  );

  const remove = useCallback(
    async (idea: LiveIdea): Promise<boolean> => {
      const r = await withBusy(idea.id, () => deleteIdea(idea));
      if (!alive.current) return false;
      if (!r) {
        toast({ tone: 'info', title: 'Still working on this card', body: 'Wait for the agent to finish, then delete it.' });
        return false;
      }
      if (!r.ok) {
        refused('Card not deleted', r);
        return false;
      }
      setIdeas((list) => list.filter((i) => i.id !== idea.id));
      setRuns((list) => list.filter((x) => x.ideaId !== idea.id));
      setSignals((list) => list.map((x) => (x.ideaId === idea.id ? (({ ideaId: _gone, ...rest }) => rest)(x) : x)));
      toast({ tone: 'info', title: `${idea.title}: deleted`, body: 'Its agent runs and history went with it. The audit log keeps a note.' });
      return true;
    },
    [withBusy, refused, toast],
  );

  const pressAuto = useCallback(
    (id: AutomationId, dry: boolean) => {
      void withBusy(autoKey(id), () => pressAutomation(id, dry)).then((r) => {
        if (!r || !alive.current) return;
        void loadAutomations().then((a) => alive.current && a.ok && setAutomations(a.data));
        if (!r.ok) {
          toast({ tone: 'warn', title: dry ? 'Test not run' : 'Not run', body: r.message });
          return;
        }
        setRuns((list) => prependRun(list, r.data));
        const news = r.data.result?.signals !== undefined;
        const made = news ? (r.data.result?.signals?.length ?? 0) : (r.data.result?.cards.length ?? 0);
        const what = news ? (made === 1 ? 'signal' : 'signals') : made === 1 ? 'card' : 'cards';
        if (r.data.status !== 'ok') toast({ tone: 'warn', title: `${news ? 'News Scout' : 'Card Builder'} didn’t finish`, body: r.data.error });
        else if (dry) toast({ tone: 'info', title: `Test: it would ${news ? 'save' : 'build'} ${made} ${what}`, body: `Nothing was ${news ? 'saved' : 'built'}. Switch it on, or run it now.` });
        else {
          const body = news
            ? made ? 'They are under Outside signals. Turn them into cards next.' : (r.data.result?.note ?? 'Nothing in the news mattered enough.')
            : made ? 'They are spotted: check each, size it, or delete it.' : 'Nothing new this time.';
          toast({ tone: 'good', title: `${news ? 'Found' : 'Built'} ${made} ${what}`, body });
          if (made) reload();
        }
      });
    },
    [withBusy, toast, reload],
  );

  const switchAuto = useCallback(
    (id: AutomationId, on: boolean) => {
      void withBusy(autoKey(id), () => switchAutomation(id, on)).then((r) => {
        if (!r || !alive.current) return;
        if (!r.ok) {
          toast({ tone: 'warn', title: 'Not changed', body: r.message });
          return;
        }
        setAutomations(r.data);
        toast({ tone: on ? 'good' : 'info', title: on ? 'Switched on' : 'Paused', body: on ? (r.data.schedule.configured ? `It now runs ${r.data.schedule.when}.` : 'The daily schedule is not set up yet, so it runs when you press Run now.') : undefined });
      });
    },
    [withBusy, toast],
  );

  const setAutopilot = useCallback(
    (on: boolean) => {
      void withBusy(AUTOPILOT_KEY, async () => {
        setAutopilotState({ busy: true, step: on ? 'Getting the agents ready' : 'Switching off' });
        const fresh = await loadAutomations();
        if (!fresh.ok) {
          toast({ tone: 'warn', title: 'Autopilot not changed', body: fresh.message });
          return;
        }
        let view = fresh.data;
        const failed: string[] = [];
        for (const id of AUTOPILOT_ORDER) {
          const a = view.automations.find((x) => x.id === id);
          if (!a || a.enabled === on) continue;
          if (on && a.testedAt === undefined) {
            setAutopilotState({ busy: true, step: `Trying it once: ${STEP_WORDS[id].toLowerCase()}` });
            const t = await pressAutomation(id, true);
            if (t.ok) setRuns((list) => prependRun(list, t.data));
            if (!t.ok || t.data.status !== 'ok') {
              failed.push(`${STEP_WORDS[id]}: ${t.ok ? (t.data.error ?? 'it did not finish') : t.message}`);
              continue;
            }
          }
          const sw = await switchAutomation(id, on);
          if (sw.ok) view = sw.data;
          else failed.push(`${STEP_WORDS[id]}: ${sw.message}`);
        }
        if (!alive.current) return;
        setAutomations(view);
        if (!on) toast({ tone: 'info', title: 'Autopilot is off', body: 'The agents stop looking each morning. Run now still works.' });
        else if (failed.length) toast({ tone: 'warn', title: 'Autopilot is only partly on', body: failed.join(' · ') });
        else toast({ tone: 'good', title: 'Autopilot is on', body: view.schedule.configured ? `The agents look for new work ${view.schedule.when}.` : 'Press Run now whenever you like: the daily schedule is not set up yet.' });
      }).finally(() => alive.current && setAutopilotState({ busy: false }));
    },
    [withBusy, toast],
  );

  const runAll = useCallback(() => {
    void withBusy(AUTOPILOT_KEY, async () => {
      let signalsFound = 0;
      let cardsMade = 0;
      const problems: string[] = [];
      for (const id of AUTOPILOT_ORDER) {
        setAutopilotState({ busy: true, step: STEP_WORDS[id] });
        const r = await pressAutomation(id, false);
        if (!alive.current) return;
        if (!r.ok) {
          // Nothing new to read is a normal quiet day, not a problem.
          if (r.code !== 'nothing_to_do') problems.push(`${STEP_WORDS[id]}: ${r.message}`);
          continue;
        }
        setRuns((list) => prependRun(list, r.data));
        if (r.data.status !== 'ok') problems.push(`${STEP_WORDS[id]}: ${r.data.error ?? 'it did not finish'}`);
        signalsFound += r.data.result?.signals?.length ?? 0;
        cardsMade += r.data.result?.signals ? 0 : (r.data.result?.cards.length ?? 0);
      }
      reload();
      const found = `${signalsFound} news ${signalsFound === 1 ? 'signal' : 'signals'} and ${cardsMade} new ${cardsMade === 1 ? 'idea' : 'ideas'}`;
      if (problems.length) toast({ tone: 'warn', title: `Done, with problems: ${found}`, body: problems.join(' · ') });
      else toast({ tone: cardsMade ? 'good' : 'info', title: cardsMade || signalsFound ? `Found ${found}` : 'Nothing new this time', body: cardsMade ? 'New ideas are waiting for you to check.' : 'The agents will look again next time.' });
    }).finally(() => alive.current && setAutopilotState({ busy: false }));
  }, [withBusy, toast, reload]);

  const ranked = useMemo(() => rankIdeas(ideas, RADAR_RATES), [ideas]);
  const board = useMemo(() => boardTop(ideas, RADAR_RATES) as LiveIdea[], [ideas]);

  return {
    load, ideas, signals, runs, ranked, board, busy, reload, move, park, score, create, run, scan, addSignal, remove,
    automations, automationsError, reloadAutomations, pressAutomation: pressAuto, switchAutomation: switchAuto,
    autopilot, setAutopilot, runAll,
  };
}
