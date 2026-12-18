import { Check, Clock, FlaskConical, Gauge, Hammer, Loader2, Square, ThumbsDown, TrendingUp } from 'lucide-react';
import type { ReactNode } from 'react';
import { rupeesShort } from '../../../domain/format';
import type { OpportunityStage, RankedOpportunity } from '../../../domain/opportunity';
import type { LiveIdea, LiveRun } from '../../../integrations/radarApi';
import { Badge } from '../../../ui/Badge';
import { Button } from '../../../ui/Button';
import { Card } from '../../../ui/Card';
import { EmptyState, Section } from '../../../ui/Layout';
import { AutopilotCard } from './AutopilotCard';
import { latestSizing } from './liveRadar';
import type { LiveRadar } from './useLiveRadar';

interface SimpleRadarProps {
  radar: LiveRadar;
  openScore: (idea: LiveIdea) => void;
  openDelete: (idea: LiveIdea) => void;
}

/** Where an idea came from, in a word. */
function fromLabel(i: LiveIdea): string {
  if (i.origin === 'agent') return i.scout === 'market' ? 'From the news' : 'From TLE’s apps';
  return 'Added by you';
}

/** "₹8.1 lakh a year · first proof in 3 weeks". */
function valueLine({ idea, score }: RankedOpportunity): string {
  const weeks = `first proof in ${idea.weeksToProof} ${idea.weeksToProof === 1 ? 'week' : 'weeks'}`;
  return `${rupeesShort(score.expectedPerYear)} a year ${idea.kind === 'threat' ? 'protected' : 'expected'} · ${weeks}`;
}

function IdeaShell({ idea, children, actions }: { idea: LiveIdea; children?: ReactNode; actions: ReactNode }) {
  return (
    <Card className="flex h-full flex-col" data-testid="simple-idea">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-display text-[16px] font-bold leading-tight text-ink">{idea.title}</h3>
        <Badge>{fromLabel(idea)}</Badge>
      </div>
      {idea.plain && <p className="mt-1.5 line-clamp-3 text-[13.5px] text-ink-2">{idea.plain}</p>}
      {children}
      <div className="mt-auto flex flex-wrap gap-2 pt-4">{actions}</div>
    </Card>
  );
}

/** A new idea: let an agent estimate its value, then set the score, or drop it. */
function NewIdea({ idea, sizing, busy, radar, openScore, openDelete }: { idea: LiveIdea; sizing?: LiveRun; busy: boolean } & SimpleRadarProps) {
  return (
    <IdeaShell
      idea={idea}
      actions={
        <>
          {sizing ? (
            <Button size="sm" variant="primary" icon={<FlaskConical size={14} />} disabled={busy} onClick={() => openScore(idea)}>Set the score</Button>
          ) : (
            <Button size="sm" variant="primary" icon={busy ? <Loader2 size={14} className="animate-spin" /> : <Gauge size={14} />} disabled={busy} onClick={() => radar.run(idea, 'size')}>
              {busy ? 'Estimating…' : 'Size it'}
            </Button>
          )}
          <Button size="sm" variant="ghost" icon={<ThumbsDown size={14} />} disabled={busy} onClick={() => openDelete(idea)}>Not for us</Button>
        </>
      }
    >
      {busy && <p className="mt-2 text-[12.5px] text-muted" role="status">An agent is estimating its value. This takes about half a minute.</p>}
      {sizing && (
        <p className="mt-2 rounded-lg bg-accent-soft px-2.5 py-1.5 text-[13px] text-ink-2" data-testid="simple-sizing">
          <span className="font-semibold text-ink">Agent’s estimate:</span> <span className="line-clamp-3">{sizing.reply}</span>
        </p>
      )}
    </IdeaShell>
  );
}

const NEXT: Partial<Record<OpportunityStage, { to: OpportunityStage; label: string; icon: ReactNode; now: string }>> = {
  board_pick: { to: 'building', label: 'Start building', icon: <Hammer size={14} />, now: 'Picked: ready to build' },
  building: { to: 'testing', label: 'Start the 30-day test', icon: <FlaskConical size={14} />, now: 'Being built' },
  testing: { to: 'scaled', label: 'It worked: scale it', icon: <TrendingUp size={14} />, now: 'In a 30-day test' },
};

/**
 * The Radar in Simple view: one autopilot card, then three short lists that each ask one thing of you:
 * check the new ideas, pick from the best ones, move picked ones along. Everything else is in Expert view.
 */
export function SimpleRadar({ radar, openScore, openDelete }: SimpleRadarProps) {
  const fresh = [...radar.ideas].filter((i) => i.stage === 'spotted').reverse();
  const byId = new Map(radar.ranked.map((r) => [r.idea.id, r]));
  const best = radar.board.map((o) => byId.get(o.id)).filter((r): r is RankedOpportunity => Boolean(r));
  const moving = radar.ranked.filter((r) => r.idea.stage in NEXT);
  const otherScored = radar.ranked.filter((r) => r.idea.stage === 'scored' && !best.some((b) => b.idea.id === r.idea.id)).length;

  return (
    <div>
      <Section title="Let the agents look for new work" subtitle="One switch. You can also add an idea yourself with Add an idea at the top.">
        <AutopilotCard radar={radar} />
      </Section>

      <Section title="New ideas to check" subtitle="Keep the good ones and drop the rest. Size it: an agent estimates the value. Then set the score so it can be ranked.">
        {fresh.length === 0 ? (
          <EmptyState title="No new ideas yet" body={<span data-testid="simple-no-ideas">Turn on autopilot or press Run once now. New ideas from the news and from TLE’s apps appear here.</span>} />
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {fresh.map((idea) => (
              <NewIdea key={idea.id} idea={idea} sizing={latestSizing(radar.runs, idea.id)} busy={radar.busy.has(idea.id)} radar={radar} openScore={openScore} openDelete={openDelete} />
            ))}
          </div>
        )}
      </Section>

      <Section title="Best ideas to build" subtitle="The scored ideas that would bring the most value soonest. Pick one to build it in two weeks.">
        {best.length === 0 ? (
          <EmptyState title="Nothing ranked yet" body="Once you set the score on a new idea, the best ones show here." />
        ) : (
          <div className="grid gap-4 md:grid-cols-3">
            {best.map((item) => {
              const idea = item.idea as LiveIdea;
              const busy = radar.busy.has(idea.id);
              return (
                <IdeaShell
                  key={idea.id}
                  idea={idea}
                  actions={
                    <>
                      <Button size="sm" variant="primary" icon={<Check size={14} />} disabled={busy} onClick={() => radar.move(idea, 'board_pick')}>Pick it</Button>
                      <Button size="sm" variant="ghost" icon={<Clock size={14} />} disabled={busy} onClick={() => radar.park(idea, true)}>Later</Button>
                    </>
                  }
                >
                  <p className="mt-2 text-[13.5px] font-semibold text-ink">{valueLine(item)}</p>
                </IdeaShell>
              );
            })}
          </div>
        )}
        {otherScored > 0 && <p className="mt-3 text-[13px] text-muted">{otherScored} more scored {otherScored === 1 ? 'idea waits' : 'ideas wait'} below these. See them all in Expert view.</p>}
      </Section>

      {moving.length > 0 && (
        <Section title="Being built" subtitle="Picked ideas, and the next step for each.">
          <div className="grid gap-4 md:grid-cols-3">
            {moving.map((item) => {
              const idea = item.idea as LiveIdea;
              const next = NEXT[idea.stage];
              const busy = radar.busy.has(idea.id);
              return (
                <IdeaShell
                  key={idea.id}
                  idea={idea}
                  actions={
                    next ? (
                      <>
                        <Button size="sm" variant="primary" icon={next.icon} disabled={busy} onClick={() => radar.move(idea, next.to)}>{next.label}</Button>
                        <Button size="sm" variant="ghost" icon={<Square size={14} />} disabled={busy} onClick={() => radar.move(idea, 'killed')}>Stop</Button>
                      </>
                    ) : null
                  }
                >
                  {next && <p className="mt-2 text-[13px] font-semibold text-accent">{next.now}</p>}
                </IdeaShell>
              );
            })}
          </div>
        </Section>
      )}

      <p className="mt-2 text-[13px] text-muted" data-testid="simple-more">
        Want the details: the news the agents read, each agent, the radar picture and every run? Switch to <span className="font-semibold">Expert</span> at the top.
      </p>
    </div>
  );
}
