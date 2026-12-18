import type { LiveIdea, LiveRun } from '../../../integrations/radarApi';
import { useExpert } from '../../../store/hooks';
import { Badge } from '../../../ui/Badge';
import { EmptyState } from '../../../ui/Layout';
import { agentName, fmtSeconds, JOB_INFO } from './liveRadar';
import { Stamp } from './RunNote';

const SIMPLE_LIMIT = 8;

/** Every agent run, newest first: who, on which card, and whether it answered. */
export function ActivityList({ runs, ideas }: { runs: readonly LiveRun[]; ideas: readonly LiveIdea[] }) {
  const expert = useExpert();
  const title = new Map(ideas.map((i) => [i.id, i.title]));
  const shown = expert ? runs : runs.slice(0, SIMPLE_LIMIT);
  if (runs.length === 0) return <EmptyState title="No agent runs yet" body="Press a job on any card, or ask the Market Scout. Every run is kept here and in the card’s case file." />;
  return (
    <ul className="divide-y divide-line/60 rounded-2xl border border-line bg-surface" data-testid="activity-list">
      {shown.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-[13px]">
          <Badge tone={r.status === 'ok' ? 'good' : 'warn'}>{r.status === 'ok' ? 'Answered' : 'Failed'}</Badge>
          <span className="font-semibold text-ink">{agentName(r.agent)}</span>
          <span className="text-ink-2">{JOB_INFO[r.job].label.toLowerCase()}{r.ideaId ? `: ${title.get(r.ideaId) ?? r.ideaId}` : ''}</span>
          {r.dry && <Badge>test</Badge>}
          {r.result && !r.dry && !r.result.signals && <Badge tone="accent">{r.result.cards.length} {r.result.cards.length === 1 ? 'card' : 'cards'} built</Badge>}
          {r.result?.signals && !r.dry && <Badge tone="accent">{r.result.signals.length} {r.result.signals.length === 1 ? 'signal' : 'signals'} found</Badge>}
          {r.by === undefined && r.automation && <Badge>daily schedule</Badge>}
          {r.memory && <Badge tone={r.memory.used ? 'memory' : 'warn'}>{r.memory.used ? 'memory checked' : 'memory missed'}</Badge>}
          <span className="ml-auto text-[12px] text-faint">
            <Stamp at={r.at} />
            {r.by ? ` · ${r.by}` : ''}
            {expert && r.durationMs !== undefined ? ` · ${fmtSeconds(r.durationMs)}` : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}
