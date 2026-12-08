import { AlertTriangle, ArrowLeft, Check, Lock, MessageCircleQuestion, Radio, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { FoldBar } from '../../components/SimpleFold';
import { StatusPill } from '../../components/badges';
import { StepTrack } from '../../components/StepTrack';
import { liveRows } from '../../live/board';
import { agentName, agentState, ago, JOURNEY, messageWords, rightNow, TEAM_AGENTS } from '../../live/mapping';
import { useLive, useLivePolling } from '../../live/useLive';
import { Card, CardHeader } from '../../ui/Card';
import { cn } from '../../ui/cn';
import { EmptyState, PageHeader, Section } from '../../ui/Layout';
import { AgentStatePill, LiveGate, LiveStrip, WhoIcon } from './LiveParts';

export function LiveRequestPage() {
  const { id = '' } = useParams();
  useLivePolling(id);
  return (
    <>
      <Link to="/live" className="mb-3 inline-flex items-center gap-1.5 text-[13px] font-semibold text-muted hover:text-ink">
        <ArrowLeft size={14} /> All live requests
      </Link>
      <LiveGate>
        <LiveStrip />
        <Detail id={id} />
      </LiveGate>
    </>
  );
}

function Detail({ id }: { id: string }) {
  const { runs, summary, asks, incidents, flows } = useLive();
  const flow = flows[id];
  const row = useMemo(() => liveRows(runs.filter((r) => r.id === id), summary, asks, incidents)[0], [runs, summary, asks, incidents, id]);
  const [showRecord, setShowRecord] = useState(false);

  if (!row) {
    return <EmptyState icon={<Radio size={22} />} title={`No request ${id} in POA`} body="It may belong to a different POA, or the address is wrong." />;
  }

  const now = rightNow({ status: row.poaStatus, stage: flow?.pipeline_stage ?? row.stage }, flow ?? { asks: asks.filter((a) => a.run_id === id), incidents: incidents.filter((i) => i.run_id === id) });
  const waitingForPerson = now.who === 'person';
  const openAsks = (flow?.asks ?? asks.filter((a) => a.run_id === id)).filter((a) => a.answered == null);
  const problems = (flow?.incidents ?? incidents.filter((i) => i.run_id === id)).filter((i) => i.status === 'open');
  const closed = row.journey >= JOURNEY.length - 1 && now.who === 'none';

  return (
    <>
      <PageHeader
        eyebrow={
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono">{row.id}</span>
            {row.tdrfId && <span className="font-mono">· {row.tdrfId}</span>}
          </span>
        }
        title={row.title}
        lede={[row.requester && `Asked by ${row.requester}`, row.project && `Project ${row.project}`, `updated ${ago(row.updatedAt)}`].filter(Boolean).join(' · ')}
        actions={<StatusPill status={row.status} />}
      />

      <Card className="mb-4">
        <StepTrack request={{ stepId: row.stepId, status: row.status, stepState: waitingForPerson ? 'waiting' : 'working' }} />
      </Card>

      <Card className="mb-4">
        <CardHeader
          eyebrow="How far it has got"
          title={closed ? 'Delivered' : `${JOURNEY[row.journey].label}`}
          subtitle={closed ? 'Finished and handed over.' : `Stage ${row.journey + 1} of ${JOURNEY.length} · ${JOURNEY[row.journey].who}`}
        />
        <ol className="grid grid-cols-7 gap-1" aria-label="Stages">
          {JOURNEY.map((j, i) => {
            const done = i < row.journey || closed;
            const here = i === row.journey && !closed;
            return (
              <li key={j.label} className="flex flex-col items-center text-center" aria-current={here ? 'step' : undefined}>
                <div className="relative flex w-full items-center justify-center">
                  {i > 0 && <span className={cn('absolute right-1/2 h-1 w-full rounded-full', i <= row.journey || closed ? 'bg-good' : 'bg-line-2')} aria-hidden="true" />}
                  <span className={cn(
                    'relative z-1 flex h-9 w-9 items-center justify-center rounded-full border-2 text-[13px] font-bold',
                    done ? 'border-good bg-good text-white' : here ? 'animate-pulse-soft border-accent bg-accent-soft text-ink' : 'border-line-2 bg-surface text-faint',
                  )}>
                    {done ? <Check size={16} strokeWidth={3} aria-hidden="true" /> : i + 1}
                  </span>
                </div>
                <span className={cn('mt-1.5 text-[12px] font-bold leading-tight', done || here ? 'text-ink' : 'text-faint')}>{j.label}</span>
                <span className="hidden text-[11px] text-muted lg:block">{j.who}</span>
              </li>
            );
          })}
        </ol>
      </Card>

      <Card className="mb-8" accent={waitingForPerson ? 'var(--person)' : now.who === 'agent' ? 'var(--agent)' : 'var(--good)'}>
        <div className="flex items-start gap-3">
          <WhoIcon who={now.who} />
          <div className="min-w-0">
            <div className="text-[12px] font-bold uppercase tracking-[0.08em] text-muted">Right now</div>
            <div className="font-display text-[18px] font-bold text-ink">{now.title}</div>
            <p className="text-[14px] text-ink-2">{now.detail}</p>
            {waitingForPerson && <p className="mt-1 text-[12.5px] text-muted">Answer in POA. FlightDeck only shows it.</p>}
          </div>
        </div>
      </Card>

      {openAsks.length > 0 && (
        <Section title="Questions waiting" subtitle="The request continues once these are answered in POA.">
          <ul className="space-y-2">
            {openAsks.map((a) => (
              <li key={a.id}>
                <Card>
                  <div className="flex items-start gap-2">
                    <MessageCircleQuestion size={16} className="mt-0.5 shrink-0 text-person" />
                    <div>
                      <p className="font-semibold text-ink">{a.question}</p>
                      {a.options.length > 0 && <p className="mt-1 text-[13px] text-muted">Choices: {a.options.map((o) => o.label).join(' · ')}</p>}
                      <p className="text-[12px] text-muted">{a.blocking ? 'Blocks the request' : 'Does not block'} · {ago(a.created_at)}</p>
                    </div>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {problems.length > 0 && (
        <Section title="Problems" subtitle="Open problems POA recorded for this request.">
          <ul className="space-y-2">
            {problems.map((p) => (
              <li key={p.id}>
                <Card accent={p.severity === 'error' ? 'var(--bad)' : 'var(--warn)'}>
                  <div className="flex items-start gap-2">
                    <AlertTriangle size={16} className={cn('mt-0.5 shrink-0', p.severity === 'error' ? 'text-bad' : 'text-warn')} />
                    <div>
                      <p className="font-semibold text-ink">{agentName(p.agent)}: {p.detail}</p>
                      <p className="text-[13px] text-ink-2">POA: {p.action}</p>
                      <p className="text-[12px] text-muted">{ago(p.created_at)}</p>
                    </div>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Who does what" subtitle="The team’s agents in the order the request travels through them.">
        <Card padded={false} className="overflow-hidden">
          <ul>
            {TEAM_AGENTS.map((a) => {
              const state = agentState(a.id, row.idx, flow ?? { incidents: problems }, waitingForPerson);
              const st = flow?.agent_status?.[a.id];
              return (
                <li key={a.id} className={cn('flex flex-wrap items-center gap-3 border-b border-line px-5 py-3 last:border-b-0', state === 'working' || state === 'waiting' ? 'bg-accent-soft/40' : '')}>
                  <span className="w-40 shrink-0 font-semibold text-ink">{a.name}</span>
                  <span className="min-w-0 flex-1 text-[13px] text-ink-2">
                    {a.does}
                    {st?.message && <span className="block text-[12.5px] text-muted">Latest: {st.message}{st.at ? ` · ${ago(st.at)}` : ''}</span>}
                  </span>
                  <AgentStatePill state={state} />
                </li>
              );
            })}
          </ul>
        </Card>
      </Section>

      {flow && now.who !== 'none' && (flow.locks.length > 0 || flow.blocked_by.length > 0) && (
        <Section title="Shared code" subtitle="Two requests never change the same code at the same time.">
          <Card>
            <div className="flex items-start gap-2 text-[13.5px] text-ink-2">
              <Lock size={16} className="mt-0.5 shrink-0 text-muted" />
              <div>
                {flow.locks.length > 0 && <p>This request holds: <span className="font-mono text-ink">{flow.locks.join(', ')}</span></p>}
                {flow.blocked_by.length > 0 && (
                  <p>Waiting for: {flow.blocked_by.map((b) => <Link key={b} to={`/live/${b}`} className="mr-1 font-mono font-semibold text-accent">{b}</Link>)}</p>
                )}
              </div>
            </div>
          </Card>
        </Section>
      )}

      {flow && flow.messages.length > 0 && (
        <Section title="The record">
          <FoldBar
            title="Messages between POA and the agents"
            summary={`${flow.messages.length} messages, newest first`}
            open={showRecord}
            onToggle={() => setShowRecord((v) => !v)}
          />
          {showRecord && (
            <Card padded={false} className="mt-3 overflow-hidden">
              <ul>
                {[...flow.messages].reverse().map((m) => (
                  <li key={m.id} className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-2.5 text-[13px] last:border-b-0">
                    <Users size={14} className="shrink-0 text-muted" />
                    <span className="min-w-0 flex-1 text-ink-2">{messageWords(m)}</span>
                    {m.status && m.status !== 'delivered' && m.status !== 'received' && <span className="text-[12px] font-semibold text-warn-ink">{m.status}</span>}
                    <span className="text-[12px] text-muted">{ago(m.created_at)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </Section>
      )}
    </>
  );
}
