import { useCallback, useRef, useState } from 'react';
import { GROWTH_AUTOMATIONS } from '../../data/growthCrew';
import { MARKET_SIGNALS } from '../../data/marketSignals';
import type { Opportunity } from '../../domain/opportunity';
import {
  applyGrowthAction,
  canManageGrowth,
  initialGrowthStates,
  type GrowthAction,
  type GrowthAutomation,
  type GrowthStates,
} from '../../domain/radarAutomations';
import type { AutomationRun } from '../../domain/types';
import { useActions, useNow, usePersona } from '../../store/hooks';

export interface GrowthView {
  list: readonly GrowthAutomation[];
  states: GrowthStates;
  canManage: boolean;
  act: (action: GrowthAction) => void;
  dryRunAll: () => void;
}

const RESULT_TONE: Record<AutomationRun['result'], 'good' | 'info' | 'warn'> = { done: 'good', asked: 'info', would: 'info', skipped: 'warn' };
const whenOf = (id: string): string => GROWTH_AUTOMATIONS.find((x) => x.id === id)?.when ?? 'Radar automation';

/**
 * Page-local Radar automations (a demo, like the Radar's ideas). Every change goes through the pure
 * applyGrowthAction, always from the latest state (kept in a ref), so two quick clicks never lose a run.
 */
export function useGrowthAutomations(ideas: readonly Opportunity[]): GrowthView {
  const [states, setStates] = useState<GrowthStates>(() => initialGrowthStates(GROWTH_AUTOMATIONS));
  const latest = useRef(states);
  const { toast } = useActions();
  const persona = usePersona();
  const now = useNow();

  const commit = useCallback((next: GrowthStates) => {
    latest.current = next;
    setStates(next);
  }, []);

  const act = useCallback(
    (action: GrowthAction) => {
      const r = applyGrowthAction(GROWTH_AUTOMATIONS, latest.current, action, persona.role, { ideas, signals: MARKET_SIGNALS, now }, persona.id);
      if (r.error) {
        toast({ tone: 'warn', title: 'Not changed', body: r.error });
        return;
      }
      commit(r.states);
      const when = whenOf(action.id);
      if (r.run) toast({ tone: RESULT_TONE[r.run.result], title: r.run.dry ? `${when}: dry run` : when, body: r.run.text });
      else if (action.type === 'switch_on') toast({ tone: 'good', title: `${when}: switched on`, body: 'It now runs for real. Runs here write to this log only.' });
      else if (action.type === 'pause') toast({ tone: 'info', title: `${when}: paused` });
    },
    [persona.role, persona.id, ideas, now, toast, commit],
  );

  const dryRunAll = useCallback(() => {
    let next = latest.current;
    for (const a of GROWTH_AUTOMATIONS) {
      const r = applyGrowthAction(GROWTH_AUTOMATIONS, next, { type: 'dry_run', id: a.id }, persona.role, { ideas, signals: MARKET_SIGNALS, now }, persona.id);
      if (r.error) {
        toast({ tone: 'warn', title: 'Not changed', body: r.error });
        return;
      }
      next = r.states;
    }
    commit(next);
    toast({ tone: 'info', title: `${GROWTH_AUTOMATIONS.length} dry runs done`, body: 'Each says what it would do. Nothing changed.' });
  }, [persona.role, persona.id, ideas, now, toast, commit]);

  return { list: GROWTH_AUTOMATIONS, states, canManage: canManageGrowth(persona.role), act, dryRunAll };
}
