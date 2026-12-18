import { AlertTriangle, ArrowRight, Bot, ClipboardList, Plus, Radio, UserRound } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { StatusPill } from '../../components/badges';
import { StepTrack } from '../../components/StepTrack';
import { isDone, liveCounts, liveRows, type LiveRow } from '../../live/board';
import { ago, JOURNEY } from '../../live/mapping';
import { useLive, useLivePolling } from '../../live/useLive';
import { Badge } from '../../ui/Badge';
import { Button, buttonClass } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { cn } from '../../ui/cn';
import { EmptyState, PageHeader, Section, Stat } from '../../ui/Layout';
import { AskCard } from './LiveForms';
import { LiveGate, LiveStrip, WhoIcon } from './LiveParts';
import { ProblemCard } from './LiveRequestPage';

/** Gate decisions POA waits for on a request page (not questions: those are answered right on the board). */
const GATE_WORDS: Record<string, string> = {
  AWAITING_PLAN_APPROVAL: 'Approve or reject the plan',
  PLAN_INVALID: 'The plan failed its checks: decide',
  AWAITING_CLARIFICATION: 'Answer POA’s questions about the request',
  INTAKE_REVIEW: 'Check the uploaded files',
  NEEDS_ATTENTION: 'Blocked tasks need a decision',
};

/** Requests that wait for a decision only a request page can take (plan approval, clarification…). */
function WaitingForPeople({ rows }: { rows: LiveRow[] }) {
  const gates = rows.filter((r) => GATE_WORDS[r.poaStatus]);
  if (!gates.length) return null;
  return (
    <Section title={`Decisions waiting (${gates.length})`} subtitle="Open the request to decide. Each one waits for you.">
      <ul className="grid gap-3 lg:grid-cols-2">
        {gates.map((r) => (
          <li key={r.id}>
            <Link to={`/live/${r.id}`} className="group relative block overflow-hidden rounded-2xl border border-line bg-surface p-4 shadow-card hover:border-line-2">
              <span className="absolute inset-y-0 left-0 w-1 bg-person" aria-hidden="true" />
              <div className="flex items-center gap-2">
                <Badge tone="person" icon={<UserRound size={12} />}>Your yes is needed</Badge>
                <span className="font-mono text-[12px] text-muted">{r.id}</span>
                <span className="ml-auto text-[12px] text-muted">{ago(r.updatedAt)}</span>
              </div>
              <div className="mt-2 text-[15px] font-bold text-ink">{GATE_WORDS[r.poaStatus]}</div>
              <div className="text-[13px] text-muted">{r.title}</div>
              <span className="mt-2 inline-flex items-center gap-1 text-[12.5px] font-semibold text-accent group-hover:underline">
                Open and decide <ArrowRight size={13} aria-hidden="true" />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Section>
  );
}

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
        lede="Every request POA is handling, where it is in the pipeline and who it waits for. Answer, approve and start requests here. The rest of FlightDeck is the demo; this page is real."
        actions={
          <Link to="/live/new" className={buttonClass('primary', 'md')}>
            <Plus size={16} aria-hidden="true" /> New request
          </Link>
        }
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
  const [showAllAsks, setShowAllAsks] = useState(false);
  return (
    <>
      <div className="mb-8 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="In progress" value={counts.inProgress} icon={<ClipboardList size={15} />} />
        <Stat label="With agents now" value={counts.withAgents} icon={<Bot size={15} />} tone="var(--agent)" />
        <Stat label="Waiting for a person" value={counts.waitingForPerson} icon={<UserRound size={15} />} tone="var(--person)" />
        <Stat label="Problems" value={counts.problems} icon={<AlertTriangle size={15} />} tone={counts.problems ? 'var(--bad)' : 'var(--good)'} />
      </div>

      <WaitingForPeople rows={rows} />

      {openAsks.length > 0 && (
        <Section
          title={`Questions waiting for people (${openAsks.length})`}
          subtitle="What POA and the team’s agents need someone to decide. POA never guesses: the request waits until it is answered, here, by e-mail reply or in Mochi."
        >
          <ul className="space-y-3">
            {openAsks.slice(0, showAllAsks ? undefined : 3).map((a) => <AskCard key={`${a.run_id}-${a.id}`} ask={a} showRequest />)}
          </ul>
          {openAsks.length > 3 && (
            <Button className="mt-3" variant="ghost" size="sm" onClick={() => setShowAllAsks((v) => !v)}>
              {showAllAsks ? 'Show fewer' : `Show all ${openAsks.length} questions`}
            </Button>
          )}
        </Section>
      )}

      {incidents.length > 0 && (
        <Section title={`Problems (${incidents.length})`} subtitle="Things that went wrong while the agents worked, and what POA did about each. Most fix themselves; errors wait for a person.">
          <ul className="space-y-2">
            {incidents.slice(0, 6).map((i) => <ProblemCard key={i.id} p={i} rid={i.run_id} showRequest />)}
          </ul>
        </Section>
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
