import { useCallback, useRef, useState } from 'react';
import { GROWTH_AUTOMATIONS } from '../../data/growthCrew';
import { MARKET_SIGNALS } from '../../data/marketSignals';
import type { Opportunity } from '../../domain/opportunity';
import { jobIdeas, radarAgentPrompt } from '../../domain/radarAgentPrompt';
import {
  applyGrowthAction,
  canManageGrowth,
  initialGrowthStates,
  switchedOnText,
  type GrowthAction,
  type GrowthAutomation,
  type GrowthContext,
  type GrowthResult,
  type GrowthStates,
} from '../../domain/radarAutomations';
import type { AutomationRun } from '../../domain/types';
import { useActions, useNow, usePersona } from '../../store/hooks';
import { useRadarAgents, type AgentConnection, type AgentNote } from './useRadarAgents';

export interface GrowthView {
  list: readonly GrowthAutomation[];
  states: GrowthStates;
  canManage: boolean;
  act: (action: GrowthAction) => void;
  /** Expert view: test every automation at once. */
  testAll: () => void;
  /** Is Open WebUI connected, and which Radar agents does it have? */
  agents: AgentConnection;
  /** What each run's agent said, by run id. */
  notes: Readonly<Record<string, AgentNote>>;
}

const RESULT_TONE: Record<AutomationRun['result'], 'good' | 'info' | 'warn'> = { done: 'good', asked: 'info', would: 'info', skipped: 'warn' };
const findAutomation = (id: string): GrowthAutomation | undefined => GROWTH_AUTOMATIONS.find((x) => x.id === id);

/** The job for a run's agent, worked out from the state before the run (so handled cards are right). */
interface AgentJob {
  a: GrowthAutomation;
  runId: string;
  prompt: string;
  /** The cards it works on, for agents that look them up in project memory first. */
  ideas: readonly Opportunity[];
}

function jobFor(a: GrowthAutomation | undefined, r: GrowthResult, before: GrowthStates, c: GrowthContext): AgentJob | null {
  if (!a || !r.run || r.run.result === 'skipped') return null;
  const handled = before[a.id]?.handled ?? [];
  const prompt = radarAgentPrompt(a, c, handled, r.run.dry);
  return prompt ? { a, runId: r.run.id, prompt, ideas: jobIdeas(a, c, handled) } : null;
}

/**
 * Page-local Radar automations (a demo, like the Radar's ideas). Every change goes through the pure
 * applyGrowthAction, always from the latest state (kept in a ref), so two quick clicks never lose a run.
 * A run done by an AI agent also hands its job to that agent in Open WebUI, when it is connected.
 */
export function useGrowthAutomations(ideas: readonly Opportunity[]): GrowthView {
  const [states, setStates] = useState<GrowthStates>(() => initialGrowthStates(GROWTH_AUTOMATIONS));
  const latest = useRef(states);
  const { toast } = useActions();
  const persona = usePersona();
  const now = useNow();
  const { connection, notes, consult } = useRadarAgents();

  const commit = useCallback((next: GrowthStates) => {
    latest.current = next;
    setStates(next);
  }, []);

  const act = useCallback(
    (action: GrowthAction) => {
      const c: GrowthContext = { ideas, signals: MARKET_SIGNALS, now };
      const before = latest.current;
      const r = applyGrowthAction(GROWTH_AUTOMATIONS, before, action, persona.role, c, persona.id);
      if (r.error) {
        toast({ tone: 'warn', title: 'Not changed', body: r.error });
        return;
      }
      commit(r.states);
      const a = findAutomation(action.id);
      const when = a?.when ?? 'Radar automation';
      if (r.run) toast({ tone: RESULT_TONE[r.run.result], title: r.run.dry ? `${when}: test` : when, body: r.run.text });
      else if (action.type === 'switch_on') toast({ tone: 'good', title: `${when}: switched on`, body: a ? switchedOnText(a) : undefined });
      else if (action.type === 'pause') toast({ tone: 'info', title: `${when}: paused` });
      const job = jobFor(a, r, before, c);
      if (job) consult(job.a, job.runId, job.prompt, job.ideas);
    },
    [persona.role, persona.id, ideas, now, toast, commit, consult],
  );

  const testAll = useCallback(() => {
    const c: GrowthContext = { ideas, signals: MARKET_SIGNALS, now };
    let next = latest.current;
    const jobs: AgentJob[] = [];
    for (const a of GROWTH_AUTOMATIONS) {
      const r = applyGrowthAction(GROWTH_AUTOMATIONS, next, { type: 'dry_run', id: a.id }, persona.role, c, persona.id);
      if (r.error) {
        toast({ tone: 'warn', title: 'Not changed', body: r.error });
        return;
      }
      const job = jobFor(a, r, next, c);
      if (job) jobs.push(job);
      next = r.states;
    }
    commit(next);
    toast({ tone: 'info', title: `${GROWTH_AUTOMATIONS.length} tests done`, body: 'Each says what it would do. Nothing changed.' });
    jobs.forEach((j) => consult(j.a, j.runId, j.prompt, j.ideas));
  }, [persona.role, persona.id, ideas, now, toast, commit, consult]);

  return { list: GROWTH_AUTOMATIONS, states, canManage: canManageGrowth(persona.role), act, testAll, agents: connection, notes };
}
