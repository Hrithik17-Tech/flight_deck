import { BookOpen, Bot, Brain, FileText, FlaskConical, Gauge, Loader2, Scale, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import type { RankedOpportunity } from '../../../domain/opportunity';
import type { IdeaJob, LiveIdea, LiveRun } from '../../../integrations/radarApi';
import { useExpert } from '../../../store/hooks';
import { Badge } from '../../../ui/Badge';
import { Button } from '../../../ui/Button';
import { Tip } from '../../../ui/Layout';
import { IdeaCard } from '../IdeaCard';
import { JOB_INFO, jobsFor, SCORABLE } from './liveRadar';
import { RunNote } from './RunNote';

const JOB_ICON: Readonly<Record<IdeaJob, ReactNode>> = {
  memory: <Brain size={14} />,
  size: <Gauge size={14} />,
  propose: <FileText size={14} />,
  lesson: <Scale size={14} />,
};

export interface CardHandlers {
  run: (idea: LiveIdea, job: IdeaJob) => void;
  openScore: (idea: LiveIdea) => void;
  openCase: (idea: LiveIdea) => void;
  openDelete: (idea: LiveIdea) => void;
}

interface LiveIdeaCardProps {
  item: RankedOpportunity;
  latest?: LiveRun;
  busy: boolean;
  handlers: CardHandlers;
  /** Board buttons (pick, park, next stage), when it is on the board. */
  boardActions?: ReactNode;
  place?: number;
  anchorId?: string;
  highlight?: boolean;
}

/**
 * One live card: the Radar's idea card, its latest agent answer, and the agent jobs that fit its
 * stage. Simple view offers the best job first; Expert view offers every job that fits.
 */
export function LiveIdeaCard({ item, latest, busy, handlers, boardActions, place, anchorId, highlight }: LiveIdeaCardProps) {
  const expert = useExpert();
  const idea = item.idea as LiveIdea;
  const jobs = jobsFor(idea.stage, idea.kind);
  const shown = expert ? jobs : jobs.slice(0, 1);
  const scorable = SCORABLE.includes(idea.stage);
  return (
    <IdeaCard
      item={item}
      {...(place !== undefined ? { place } : {})}
      {...(anchorId ? { anchorId } : {})}
      {...(highlight !== undefined ? { highlight } : {})}
      actions={
        <>
          {boardActions}
          {shown.map((job) => (
            <Tip key={job} text={`${JOB_INFO[job].who}: ${JOB_INFO[job].does}`}>
              <Button size="sm" variant={job === jobs[0] && !boardActions ? 'primary' : 'secondary'} icon={busy ? <Loader2 size={14} className="animate-spin" /> : JOB_ICON[job]} disabled={busy} onClick={() => handlers.run(idea, job)}>
                {JOB_INFO[job].label}
              </Button>
            </Tip>
          ))}
          {scorable && (
            <Button size="sm" variant="ghost" icon={<FlaskConical size={14} />} disabled={busy} onClick={() => handlers.openScore(idea)}>
              {idea.stage === 'spotted' ? 'Set the score' : 'Change the score'}
            </Button>
          )}
          <Button size="sm" variant="ghost" icon={<BookOpen size={14} />} onClick={() => handlers.openCase(idea)}>
            Case file
          </Button>
          <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} disabled={busy} onClick={() => handlers.openDelete(idea)} aria-label={`Delete ${idea.title}`}>
            Delete
          </Button>
        </>
      }
    >
      {idea.origin === 'agent' && (
        <div className="mt-2">
          <Badge wrap tone="accent" icon={<Bot size={12} />}>Built by the Card Builder: check it, size it or delete it</Badge>
        </div>
      )}
      {idea.sample && idea.stage !== 'spotted' && (
        <div className="mt-2">
          <Badge wrap tone="warn">Sample numbers: set the score to confirm</Badge>
        </div>
      )}
      {busy && <p className="mt-2 text-[12.5px] text-muted" role="status">Working on it: project memory first when the agent uses it, then the agent. This can take a minute.</p>}
      {latest && <RunNote run={latest} compact />}
    </IdeaCard>
  );
}
