import { AlertTriangle, Bot, ClipboardList, MessageCircleQuestion, Radio, UserRound } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { StatusPill } from '../../components/badges';
import { StepTrack } from '../../components/StepTrack';
import { isDone, liveCounts, liveRows, type LiveRow } from '../../live/board';
import { agentName, ago, JOURNEY } from '../../live/mapping';
import { useLive, useLivePolling } from '../../live/useLive';
import { Badge } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { cn } from '../../ui/cn';
import { EmptyState, PageHeader, Section, Stat } from '../../ui/Layout';
import { LiveGate, LiveStrip, WhoIcon } from './LiveParts';

type Filter = 'open' | 'person' | 'agents' | 'done' | 'all';

const FILTERS: { id: Filter; label: string; keep: (r: LiveRow) => boolean }[] = [
  { id: 'open', label: 'In progress', keep: (r) => !isDone(r) },
  { id: 'person', label: 'Waiting for a person', keep: (r) => !isDone(r) && r.now.who === 'person' },
  { id: 'agents', label: 'With agents', keep: (r) => !isDone(r) && r.now.who === 'agent' },
  { id: 'done', label: 'Done', keep: isDone },
  { id: 'all', label: 'All', keep: () => true },
];

export function LivePage() {
  useLivePolling();
  return (
    <>
      <PageHeader
        eyebrow="Live from POA"
        icon={<Radio size={14} />}
        title="Real requests, right now"
        lede="Every request POA is handling, where it is in the pipeline and who it waits for. The rest of FlightDeck is the demo; this page is real."
      />
      <LiveGate>
        <LiveStrip />
        <Board />
      </LiveGate>
    </>
  );
}

function Board() {
  const { runs, summary, asks, incidents } = useLive();
  const rows = useMemo(() => liveRows(runs, summary, asks, incidents), [runs, summary, asks, incidents]);
  const counts = liveCounts(rows);
  const [filter, setFilter] = useState<Filter>('open');
  const shown = rows.filter(FILTERS.find((f) => f.id === filter)!.keep);
  const openAsks = asks.filter((a) => a.answered == null);
  return (
    <>
      <div className="mb-8 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="In progress" value={counts.inProgress} icon={<ClipboardList size={15} />} />
        <Stat label="With agents now" value={counts.withAgents} icon={<Bot size={15} />} tone="var(--agent)" />
        <Stat label="Waiting for a person" value={counts.waitingForPerson} icon={<UserRound size={15} />} tone="var(--person)" />
        <Stat label="Problems" value={counts.problems} icon={<AlertTriangle size={15} />} tone={counts.problems ? 'var(--bad)' : 'var(--good)'} />
      </div>

      {(openAsks.length > 0 || incidents.length > 0) && (
        <div className="mb-8 grid gap-4 lg:grid-cols-2">
          <Card>
            <div className="mb-2 flex items-center gap-2 font-display text-[16px] font-bold text-ink">
              <MessageCircleQuestion size={16} className="text-person" /> Questions waiting for people ({openAsks.length})
            </div>
            {openAsks.length === 0 ? <p className="text-[13px] text-muted">None.</p> : (
              <ul className="space-y-2">
                {openAsks.slice(0, 6).map((a) => (
                  <li key={`${a.run_id}-${a.id}`} className="text-[13px]">
                    <Link to={`/live/${a.run_id}`} className="font-semibold text-ink hover:text-accent">{a.title || a.run_id}</Link>
                    <span className="text-muted"> · {a.requester || 'requester'} · {ago(a.created_at)}</span>
                    <p className="line-clamp-2 text-ink-2">{a.question}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <div className="mb-2 flex items-center gap-2 font-display text-[16px] font-bold text-ink">
              <AlertTriangle size={16} className="text-bad" /> Problems ({incidents.length})
            </div>
            {incidents.length === 0 ? <p className="text-[13px] text-muted">None open.</p> : (
              <ul className="space-y-2">
                {incidents.slice(0, 6).map((i) => (
                  <li key={i.id} className="text-[13px]">
                    <Link to={`/live/${i.run_id}`} className="font-semibold text-ink hover:text-accent">{i.run_id}</Link>
                    <span className="text-muted"> · {agentName(i.agent)} · {ago(i.created_at)}</span>
                    <p className="line-clamp-2 text-ink-2">{i.detail}</p>
                    <p className="text-[12px] text-muted">POA: {i.action}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}

      <Section
        title="Requests"
        subtitle={`${rows.length} in POA. Stages follow FlightDeck’s track; the words under it are POA’s seven plain stages.`}
        actions={
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter requests">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                role="tab"
                aria-selected={filter === f.id}
                onClick={() => setFilter(f.id)}
                className={cn('rounded-xl border px-3 py-1.5 text-[13px] font-semibold', filter === f.id ? 'border-accent bg-accent-soft text-ink' : 'border-line bg-surface text-ink-2 hover:bg-surface-2')}
              >
                {f.label} <span className="ml-1 text-muted">{rows.filter(f.keep).length}</span>
              </button>
            ))}
          </div>
        }
      >
        {shown.length === 0 ? (
          <EmptyState icon={<ClipboardList size={22} />} title="Nothing here" body="No request matches this filter." />
        ) : (
          <Card padded={false} className="overflow-hidden">
            <div className="hidden grid-cols-[150px_minmax(0,1.6fr)_120px_minmax(180px,1.2fr)_minmax(200px,1.3fr)_90px] gap-4 border-b border-line bg-surface-2 px-5 py-2.5 text-[11.5px] font-bold uppercase tracking-[0.08em] text-muted xl:grid">
              <span>Request</span><span>What</span><span>Status</span><span>Journey</span><span>Waiting on</span><span>Updated</span>
            </div>
            <ul>
              {shown.map((r) => <Row key={r.id} row={r} />)}
            </ul>
          </Card>
        )}
      </Section>

      <Section title="The team’s agents" subtitle="Connected to POA. A request travels through them in this order.">
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {(summary?.agents ?? []).map((a) => (
            <li key={a.id}>
              <Card className="h-full">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-ink">{a.name}</span>
                  <Badge tone={a.connected ? 'good' : 'neutral'}>{a.connected ? 'Connected' : 'Not connected'}</Badge>
                </div>
                <p className="mt-1 text-[12.5px] text-muted">{a.owner ? `Owner: ${a.owner}` : 'No owner yet'}</p>
              </Card>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

function Row({ row }: { row: LiveRow }) {
  return (
    <li className="border-b border-line last:border-b-0">
      <Link
        to={`/live/${row.id}`}
        className="grid gap-2 px-5 py-3.5 hover:bg-surface-2 xl:grid-cols-[150px_minmax(0,1.6fr)_120px_minmax(180px,1.2fr)_minmax(200px,1.3fr)_90px] xl:items-center xl:gap-4"
      >
        <span className="flex flex-wrap gap-1">
          <span className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[12px] font-semibold text-ink">{row.id}</span>
          {row.tdrfId && <span className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[12px] text-ink-2">{row.tdrfId}</span>}
        </span>
        <span className="min-w-0">
          <span className="block truncate font-semibold text-ink">{row.title}</span>
          <span className="block truncate text-[12.5px] text-muted">
            {[row.requester, row.project].filter(Boolean).join(' · ') || (row.team ? 'Team pipeline' : 'Inside POA')}
          </span>
        </span>
        <span><StatusPill status={row.status} /></span>
        <span className="min-w-0">
          <StepTrack request={{ stepId: row.stepId, status: row.status, stepState: row.now.who === 'person' ? 'waiting' : 'working' }} size="sm" />
          <span className="mt-1 block truncate text-[12px] text-muted">Stage {row.journey + 1} of {JOURNEY.length} · {row.journeyLabel}</span>
        </span>
        <span className="flex min-w-0 items-center gap-2">
          <WhoIcon who={row.now.who} />
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-semibold text-ink">{row.now.title}</span>
            {(row.problems > 0 || row.questions > 0) && (
              <span className="block text-[12px] text-muted">
                {row.problems > 0 && <span className="font-semibold text-bad-ink">{row.problems} problem{row.problems > 1 ? 's' : ''}</span>}
                {row.problems > 0 && row.questions > 0 && ' · '}
                {row.questions > 0 && `${row.questions} question${row.questions > 1 ? 's' : ''}`}
              </span>
            )}
          </span>
        </span>
        <span className="text-[12.5px] text-muted">{ago(row.updatedAt)}</span>
      </Link>
    </li>
  );
}
