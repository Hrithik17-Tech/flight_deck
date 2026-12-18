import { useCallback, useMemo, useState } from 'react';
import { OPPORTUNITIES } from '../../data/opportunities';
import { applyRadarAction, boardTop, canDecide, rankIdeas, STAGE_LABEL, type Opportunity, type OpportunityStage, type RankedOpportunity } from '../../domain/opportunity';
import { useActions, usePersona } from '../../store/hooks';
import { RADAR_RATES } from './rates';

export interface RadarView {
  ideas: readonly Opportunity[];
  ranked: RankedOpportunity[];
  board: Opportunity[];
  canDecide: boolean;
  move: (id: string, to: OpportunityStage) => void;
  park: (id: string, parked: boolean) => void;
}

/** Page-local board state (a demo on sample data): every change goes through the pure applyRadarAction. */
export function useRadar(): RadarView {
  const [ideas, setIdeas] = useState<readonly Opportunity[]>(OPPORTUNITIES);
  const { toast } = useActions();
  const role = usePersona().role;

  const move = useCallback(
    (id: string, to: OpportunityStage) => {
      const r = applyRadarAction(ideas, { type: 'move', id, to }, role);
      if (r.error) {
        toast({ tone: 'warn', title: 'Not moved', body: r.error });
        return;
      }
      setIdeas(r.ideas);
      if (r.changed) toast({ tone: 'good', title: `${r.changed.title}: ${STAGE_LABEL[to].toLowerCase()}`, body: to === 'board_pick' ? 'Next step: file it as a FlightDeck request, so every gate applies. This demo does not file it for you.' : undefined });
    },
    [ideas, role, toast],
  );

  const park = useCallback(
    (id: string, parked: boolean) => {
      const r = applyRadarAction(ideas, { type: 'park', id, parked }, role);
      if (r.error) {
        toast({ tone: 'warn', title: 'Not changed', body: r.error });
        return;
      }
      setIdeas(r.ideas);
      if (r.changed) toast({ tone: 'info', title: parked ? `${r.changed.title}: parked for next month` : `${r.changed.title}: back on the list` });
    },
    [ideas, role, toast],
  );

  const ranked = useMemo(() => rankIdeas(ideas, RADAR_RATES), [ideas]);
  const board = useMemo(() => boardTop(ideas, RADAR_RATES), [ideas]);
  return { ideas, ranked, board, canDecide: canDecide(role), move, park };
}
