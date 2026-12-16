import { Archive, Check, FlaskConical, Hammer, RotateCcw, Square, TrendingUp } from 'lucide-react';
import type { ReactNode } from 'react';
import type { OpportunityStage, RankedOpportunity } from '../../../domain/opportunity';
import type { LiveIdea, LiveRun } from '../../../integrations/radarApi';
import { Button } from '../../../ui/Button';
import { EmptyState } from '../../../ui/Layout';
import { LiveIdeaCard, type CardHandlers } from './LiveIdeaCard';

const NEXT_STEP: Partial<Record<OpportunityStage, { to: OpportunityStage; label: string; icon: ReactNode }>> = {
  board_pick: { to: 'building', label: 'Start the build', icon: <Hammer size={14} /> },
  building: { to: 'testing', label: 'Start the 30-day test', icon: <FlaskConical size={14} /> },
  testing: { to: 'scaled', label: 'Scale it', icon: <TrendingUp size={14} /> },
};

interface LiveBoardProps {
  ranked: readonly RankedOpportunity[];
  board: readonly LiveIdea[];
  latest: ReadonlyMap<string, LiveRun>;
  busy: ReadonlySet<string>;
  handlers: CardHandlers;
  move: (idea: LiveIdea, to: OpportunityStage) => void;
  park: (idea: LiveIdea, parked: boolean) => void;
}

/** This month's board on live cards: the top 3 to pick or park, what is picked and moving, and what is parked. */
export function LiveBoard({ ranked, board, latest, busy, handlers, move, park }: LiveBoardProps) {
  const byId = new Map(ranked.map((r) => [r.idea.id, r]));
  const top = board.map((o) => byId.get(o.id)).filter((r): r is RankedOpportunity => Boolean(r));
  const inFlight = ranked.filter((r) => r.idea.stage in NEXT_STEP);
  const parked = ranked.filter((r) => r.idea.parked && r.idea.stage === 'scored');
  const card = (item: RankedOpportunity, actions: ReactNode, place?: number) => {
    const idea = item.idea as LiveIdea;
    return (
      <LiveIdeaCard
        key={idea.id}
        item={item}
        latest={latest.get(idea.id)}
        busy={busy.has(idea.id)}
        handlers={handlers}
        boardActions={actions}
        {...(place !== undefined ? { place } : {})}
      />
    );
  };
  return (
    <div className="space-y-5">
      {top.length === 0 ? (
        <EmptyState title="Nothing scored and ready for the board" body="Size a spotted card with Fit & Size, then set its score. Cards waiting for an outside decision never go on the board." />
      ) : (
        <div className="grid gap-4 lg:grid-cols-3" data-testid="live-board">
          {top.map((item, i) => {
            const idea = item.idea as LiveIdea;
            const off = busy.has(idea.id);
            return card(
              item,
              <>
                <Button size="sm" variant="primary" icon={<Check size={14} />} disabled={off} onClick={() => move(idea, 'board_pick')}>Pick</Button>
                <Button size="sm" icon={<Archive size={14} />} disabled={off} onClick={() => park(idea, true)}>Park</Button>
              </>,
              i + 1,
            );
          })}
        </div>
      )}
      {inFlight.length > 0 && (
        <div>
          <h3 className="mb-2 text-[12px] font-bold tracking-[0.08em] text-muted uppercase">Picked and moving</h3>
          <div className="grid gap-4 lg:grid-cols-3">
            {inFlight.map((item) => {
              const idea = item.idea as LiveIdea;
              const next = NEXT_STEP[idea.stage];
              const off = busy.has(idea.id);
              return card(
                item,
                next ? (
                  <>
                    <Button size="sm" variant="primary" icon={next.icon} disabled={off} onClick={() => move(idea, next.to)}>{next.label}</Button>
                    <Button size="sm" icon={<Square size={14} />} disabled={off} onClick={() => move(idea, 'killed')}>Stop, keep the lesson</Button>
                  </>
                ) : null,
              );
            })}
          </div>
        </div>
      )}
      {parked.length > 0 && (
        <div>
          <h3 className="mb-2 text-[12px] font-bold tracking-[0.08em] text-muted uppercase">Parked for next month</h3>
          <div className="flex flex-wrap gap-2">
            {parked.map((item) => (
              <Button key={item.idea.id} size="sm" icon={<RotateCcw size={14} />} disabled={busy.has(item.idea.id)} onClick={() => park(item.idea as LiveIdea, false)}>
                Bring back: {item.idea.title}
              </Button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
