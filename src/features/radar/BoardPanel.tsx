import { Archive, Check, FlaskConical, Hammer, RotateCcw, Square, TrendingUp } from 'lucide-react';
import type { ReactNode } from 'react';
import { BOARD_SEATS, type OpportunityStage, type RankedOpportunity } from '../../domain/opportunity';
import { Button, type ButtonVariant } from '../../ui/Button';
import { Tip } from '../../ui/Layout';
import { IdeaCard } from './IdeaCard';
import type { RadarView } from './useRadar';

interface DecideProps {
  allowed: boolean;
  onClick: () => void;
  icon: ReactNode;
  variant?: ButtonVariant;
  children: ReactNode;
}

/** A board button. Other seats see it greyed out, with who may press it. */
function Decide({ allowed, onClick, icon, variant = 'secondary', children }: DecideProps) {
  const button = (
    <Button size="sm" variant={variant} icon={icon} onClick={onClick} disabled={!allowed}>
      {children}
    </Button>
  );
  return allowed ? button : <Tip text={`Only the board decides: ${BOARD_SEATS}. Switch seat at the top.`}>{button}</Tip>;
}

const NEXT_STEP: Partial<Record<OpportunityStage, { to: OpportunityStage; label: string; icon: ReactNode }>> = {
  board_pick: { to: 'building', label: 'Start the build', icon: <Hammer size={14} /> },
  building: { to: 'testing', label: 'Start the 30-day test', icon: <FlaskConical size={14} /> },
  testing: { to: 'scaled', label: 'Scale it', icon: <TrendingUp size={14} /> },
};

function InFlightActions({ item, view }: { item: RankedOpportunity; view: RadarView }) {
  const next = NEXT_STEP[item.idea.stage];
  if (!next) return null;
  return (
    <>
      <Decide allowed={view.canDecide} variant="primary" icon={next.icon} onClick={() => view.move(item.idea.id, next.to)}>{next.label}</Decide>
      <Decide allowed={view.canDecide} icon={<Square size={14} />} onClick={() => view.move(item.idea.id, 'killed')}>Stop, keep the lesson</Decide>
    </>
  );
}

/** This month's board: the top 3 to pick or park, then what the board already picked. */
export function BoardPanel({ view }: { view: RadarView }) {
  const byId = new Map(view.ranked.map((r) => [r.idea.id, r]));
  const top = view.board.map((o) => byId.get(o.id)).filter((r): r is RankedOpportunity => Boolean(r));
  const inFlight = view.ranked.filter((r) => r.idea.stage in NEXT_STEP);
  const parked = view.ranked.filter((r) => r.idea.parked && r.idea.stage === 'scored');
  return (
    <div className="space-y-5">
      {!view.canDecide && (
        <p className="text-[13px] text-muted" data-testid="radar-board-note">
          You can look around. Only the board decides: {BOARD_SEATS}. Switch seat at the top to try it.
        </p>
      )}
      <div className="grid gap-4 lg:grid-cols-3">
        {top.map((item, i) => (
          <IdeaCard
            key={item.idea.id}
            item={item}
            place={i + 1}
            actions={
              <>
                <Decide allowed={view.canDecide} variant="primary" icon={<Check size={14} />} onClick={() => view.move(item.idea.id, 'board_pick')}>Pick</Decide>
                <Decide allowed={view.canDecide} icon={<Archive size={14} />} onClick={() => view.park(item.idea.id, true)}>Park</Decide>
              </>
            }
          />
        ))}
      </div>
      {inFlight.length > 0 && (
        <div>
          <h3 className="mb-2 text-[12px] font-bold tracking-[0.08em] text-muted uppercase">Picked and moving</h3>
          <div className="grid gap-4 lg:grid-cols-3">
            {inFlight.map((item) => <IdeaCard key={item.idea.id} item={item} actions={<InFlightActions item={item} view={view} />} />)}
          </div>
        </div>
      )}
      {parked.length > 0 && (
        <div>
          <h3 className="mb-2 text-[12px] font-bold tracking-[0.08em] text-muted uppercase">Parked for next month</h3>
          <div className="flex flex-wrap gap-2">
            {parked.map((item) => (
              <Decide key={item.idea.id} allowed={view.canDecide} icon={<RotateCcw size={14} />} onClick={() => view.park(item.idea.id, false)}>
                Bring back: {item.idea.title}
              </Decide>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
