import { AlertTriangle, ArrowLeft, Check, Lock, Loader2, Radio, RotateCcw, Send, Ticket, Users, XCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { FoldBar } from '../../components/SimpleFold';
import { StatusPill } from '../../components/badges';
import { StepTrack } from '../../components/StepTrack';
import { liveRows } from '../../live/board';
import { poa } from '../../live/client';
import { agentName, agentState, ago, JOURNEY, messageWords, rightNow, TEAM_AGENTS } from '../../live/mapping';
import type { PoaIncident, PoaRunDetail } from '../../live/types';
import { useLive, useLiveAction, useLivePolling, useServerlessDriver } from '../../live/useLive';
import { useExpert } from '../../store/hooks';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card, CardHeader } from '../../ui/Card';
import { cn } from '../../ui/cn';
import { inputClass } from '../../ui/Controls';
import { EmptyState, PageHeader, Section } from '../../ui/Layout';
import { CancelModal, ChangeRequest, LiveDecisions } from './LiveDecisions';
import { LiveDesignReview } from './LiveDesignReview';
import { AnsweredAsk, AskCard, ExtLink, ReasonModal } from './LiveForms';
import { AgentStatePill, LiveGate, LiveStrip, WhoIcon } from './LiveParts';

const TERMINAL = new Set(['COMPLETED', 'COMPLETED_WITH_ISSUES', 'CANCELLED']);
/** Where a person may change what was asked after the work started. */
const CHANGEABLE = new Set(['CONTRACTS_ISSUED', 'EXECUTING', 'NEEDS_ATTENTION', 'COMPLETED', 'COMPLETED_WITH_ISSUES']);
/** POA's own stages: when one stopped half way, Resume starts it again. */
const RESUMABLE = new Set(['INTAKE_DONE', 'REQUIREMENTS_ACCEPTED', 'GAP_ANALYSED', 'PLAN_APPROVED', 'CONTRACTS_ISSUED', 'EXECUTING']);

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
  const { runs, summary, asks, incidents, flows, details, designs } = useLive();
  const expert = useExpert();
  const flow = flows[id];
  const detail = details[id];
  const row = useMemo(() => liveRows(runs.filter((r) => r.id === id), summary, asks, incidents)[0], [runs, summary, asks, incidents, id]);
  const [showRecord, setShowRecord] = useState(false);
  const [showChange, setShowChange] = useState(false);
  const [cancel, setCancel] = useState(false);
  const { act, busy } = useLiveAction(id);
  const driving = useServerlessDriver(id, detail?.run.status ?? row?.poaStatus, detail?.error, detail?.run.waiting_for);

  if (!row) {
    return <EmptyState icon={<Radio size={22} />} title={`No request ${id} in POA`} body="It may belong to a different POA, or the address is wrong." />;
  }

  const now = rightNow({ status: row.poaStatus, stage: flow?.pipeline_stage ?? row.stage }, flow ?? { asks: asks.filter((a) => a.run_id === id), incidents: incidents.filter((i) => i.run_id === id) });
  const waitingForPerson = now.who === 'person';
  const allAsks = (flow?.asks ?? asks.filter((a) => a.run_id === id)).map((a) => ({ ...a, run_id: id, title: row.title, requester: row.requester }));
  const openAsks = allAsks.filter((a) => a.answered == null);
  const answered = allAsks.filter((a) => a.answered != null);
  const problems = (flow?.incidents ?? incidents.filter((i) => i.run_id === id)).filter((i) => i.status === 'open');
  const closed = row.journey >= JOURNEY.length - 1 && now.who === 'none';
  const terminal = TERMINAL.has(row.poaStatus);
  const deployUrl = detail?.settings.deployment?.url;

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
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status={row.status} />
            {RESUMABLE.has(row.poaStatus) && expert && (
              <Button size="sm" icon={<RotateCcw size={14} />} disabled={busy} onClick={() => void act(() => poa.resume(id), 'POA picked the request up again')}>
                Resume
              </Button>
            )}
            {!terminal && (
              <Button size="sm" variant="ghost" icon={<XCircle size={14} />} onClick={() => setCancel(true)}>
                Cancel request
              </Button>
            )}
          </div>
        }
      />
      <CancelModal rid={id} open={cancel} onClose={() => setCancel(false)} />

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
          <div className="min-w-0 flex-1">
            <div className="text-[12px] font-bold uppercase tracking-[0.08em] text-muted">Right now</div>
            <div className="font-display text-[18px] font-bold text-ink">{now.title}</div>
            <p className="text-[14px] text-ink-2">{now.detail}</p>
            {waitingForPerson && <p className="mt-1 text-[12.5px] text-muted">Decide below. Your answer goes straight to POA, under your POA sign-in.</p>}
            {driving && (
              <p className="mt-1 inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-accent" role="status">
                <Loader2 size={13} className="animate-spin" aria-hidden="true" /> Working on the next stage. On the hosted POA it moves while this page is open.
              </p>
            )}
            {deployUrl && /^https?:\/\//i.test(deployUrl) && <p className="mt-1 text-[13px]">Live at <ExtLink href={deployUrl}>{deployUrl}</ExtLink></p>}
          </div>
        </div>
      </Card>

      {openAsks.length > 0 && (
        <Section title="Your answer is needed" subtitle="Answer here. The request continues as soon as POA has the answers it waits for.">
          <ul className="space-y-3">
            {openAsks.map((a) => <AskCard key={a.id} ask={a} />)}
          </ul>
        </Section>
      )}

      {detail && <LiveDecisions detail={detail} />}

      {problems.length > 0 && (
        <Section title="Something needs attention" subtitle="Problems POA recorded for this request, and what it is doing about each.">
          <ul className="space-y-2">
            {problems.map((p) => <ProblemCard key={p.id} p={p} rid={id} />)}
          </ul>
        </Section>
      )}

      {designs[id] && designs[id].length > 0 && <LiveDesignReview rid={id} designs={designs[id]} />}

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

      {detail && <TheWork detail={detail} flow={flow} />}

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

      {CHANGEABLE.has(row.poaStatus) && (
        <Section title="Change what was asked">
          <FoldBar title="Request a change" summary="POA pauses the work, reads the change and proposes a new plan for approval." open={showChange} onToggle={() => setShowChange((v) => !v)} />
          {showChange && <Card className="mt-3"><ChangeRequest rid={id} /></Card>}
        </Section>
      )}

      {(answered.length > 0 || (detail?.decisions.length ?? 0) > 0) && (
        <Section title="Decided so far">
          <ul className="space-y-1.5">
            {answered.map((a) => <AnsweredAsk key={a.id} ask={a} />)}
            {(detail?.decisions ?? []).filter((d) => !d.subject.startsWith('ask:')).slice(-6).reverse().map((d) => (
              <li key={`${d.subject}-${d.created_at}`} className="rounded-xl border border-line bg-surface-2 px-3 py-2 text-[13px]">
                <span className="font-semibold text-ink">{d.kind.replaceAll('_', ' ').toLowerCase()}</span> <span className="text-ink-2">{d.subject}</span>
                <span className="text-muted"> · {d.actor} · {ago(d.created_at)}{d.reason ? ` · ${d.reason}` : ''}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {flow && (flow.messages.length > 0 || expert) && (
        <Section title="The record">
          <FoldBar
            title="Messages between POA and the agents"
            summary={`${flow.messages.length} messages, newest first${expert ? ' · send a command to an agent' : ''}`}
            open={showRecord}
            onToggle={() => setShowRecord((v) => !v)}
          />
          {showRecord && (
            <>
              {expert && !terminal && <AgentCommand rid={id} />}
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
            </>
          )}
        </Section>
      )}
    </>
  );
}

/** Which kinds of problem are, in plain words. */
const INCIDENT: Record<string, string> = {
  TIMEOUT: 'No answer in time', DELIVERY_FAILED: 'Could not reach an agent', NOT_CONNECTED: 'Agent not connected yet',
  AGENT_REJECTED: 'Agent refused a message', AGENT_ERROR: 'Agent reported an error', STALLED: 'Nothing happening',
  LOOP: 'Too many rework loops', HUMAN_WAIT: 'Waiting on a person', ASSIGNMENT: 'Nobody to assign it to',
  DEADLOCK: 'Agents waiting on each other', OUT_OF_ORDER: 'Message out of order', SKIPPED: 'Stage not reported',
  ARCH_CHANGES: 'Changes asked for the architecture', WRONG_SENDER: 'Unexpected sender',
};

export function incidentTitle(kind: string): string {
  return INCIDENT[kind] ?? kind.replaceAll('_', ' ').toLowerCase();
}

/** An open problem. Errors wait for a person; marking one as fixed resumes what it paused. */
export function ProblemCard({ p, rid, showRequest }: { p: PoaIncident; rid: string; showRequest?: boolean }) {
  const { act, busy } = useLiveAction(rid);
  const [open, setOpen] = useState(false);
  const error = p.severity === 'error';
  return (
    <li>
      <Card accent={error ? 'var(--bad)' : 'var(--warn)'}>
        <div className="flex flex-wrap items-start gap-3">
          <AlertTriangle size={16} className={cn('mt-0.5 shrink-0', error ? 'text-bad' : 'text-warn')} />
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-ink">
              {incidentTitle(p.kind)}
              {p.agent && <span className="font-normal text-muted"> · {agentName(p.agent)}</span>}
              {showRequest && <Link to={`/live/${p.run_id}`} className="ml-1.5 font-mono text-[12px] text-accent">{p.run_id}</Link>}
            </p>
            <p className="text-[13.5px] text-ink-2">{p.detail}</p>
            <p className="text-[12.5px] text-muted">What POA is doing: {p.action || 'working on it'} · {ago(p.created_at)}</p>
          </div>
          {error ? (
            <Button size="sm" onClick={() => setOpen(true)}>Mark as fixed</Button>
          ) : (
            <Badge tone="warn">Noted</Badge>
          )}
        </div>
      </Card>
      <ReasonModal
        open={open}
        onClose={() => setOpen(false)}
        title="Mark this problem as fixed"
        lead="Say what was done. Work this problem paused is resumed."
        label="What was done"
        placeholder="e.g. access granted on leave-portal"
        required={false}
        confirm="Mark as fixed"
        busy={busy}
        onSubmit={(note) => act(() => poa.resolveIncident(p.id, note), 'Problem marked as fixed')}
      />
    </li>
  );
}

/** Which team agent does a kind of task. */
function taskAgent(type: string): string {
  return ({ ARCHITECTURE_DESIGN: 'Architecture agent', UI_DESIGN: 'UI/UX Design agent', TESTING: 'Testing agent', VERIFICATION: 'Testing agent',
    SECURITY_REVIEW: 'Testing agent', PERFORMANCE_OPTIMIZATION: 'Testing agent', DEPLOYMENT: 'Handoff agent', DOCUMENTATION: 'Coding agent',
    REQUIREMENT_ANALYSIS: 'POA', RESEARCH: 'POA', CODE_ANALYSIS: 'Memory agent' } as Record<string, string>)[type] ?? 'Coding agent';
}

const TASK_STATE: Record<string, { label: string; tone: 'good' | 'accent' | 'person' | 'bad' | 'neutral' }> = {
  VERIFIED: { label: 'Done', tone: 'good' }, VERIFIED_WITH_WARNINGS: { label: 'Done', tone: 'good' },
  DISPATCHED: { label: 'In progress', tone: 'accent' }, RUNNING: { label: 'In progress', tone: 'accent' }, RETRYING: { label: 'Trying again', tone: 'accent' },
  VERIFICATION_PENDING: { label: 'Being checked', tone: 'person' }, BLOCKED: { label: 'Blocked', tone: 'bad' }, FAILED: { label: 'Failed', tone: 'bad' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' }, SUPERSEDED: { label: 'Replaced', tone: 'neutral' },
};

/** The plan's tasks, who does each and how far it is; and the Jira tickets once they exist. */
function TheWork({ detail, flow }: { detail: PoaRunDetail; flow?: { jira?: { created?: { key: string; url?: string }[]; status?: Record<string, { status?: string; assignee?: string }> } | null; architecture?: { approved?: boolean | null; links?: { document?: string; ui?: string } } | null } }) {
  const expert = useExpert();
  const [all, setAll] = useState(false);
  const tasks = detail.plan?.draft.tasks ?? [];
  const state = Object.fromEntries(detail.tasks.map((t) => [t.key, t.state]));
  const tickets = flow?.jira?.created ?? [];
  const arch = flow?.architecture?.links;
  if (!tasks.length && !tickets.length) return null;
  const shown = all || expert ? tasks : tasks.slice(0, 8);
  return (
    <Section title={`The work${tasks.length ? ` (${tasks.length} tasks)` : ''}`} subtitle="What will be done and by which agent.">
      {tasks.length > 0 && (
        <Card padded={false} className="overflow-hidden">
          <ul>
            {shown.map((t) => {
              const s = state[t.key] ? TASK_STATE[state[t.key]] ?? { label: state[t.key].replaceAll('_', ' ').toLowerCase(), tone: 'neutral' as const } : { label: 'Planned', tone: 'neutral' as const };
              return (
                <li key={t.key} className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-2.5 text-[13.5px] last:border-b-0">
                  {expert && <span className="w-14 shrink-0 font-mono text-[12px] text-muted">{t.key}</span>}
                  <span className="min-w-0 flex-1 text-ink">{t.title}</span>
                  <span className="text-[12.5px] text-muted">{taskAgent(t.type)}</span>
                  <Badge tone={s.tone}>{s.label}</Badge>
                </li>
              );
            })}
          </ul>
          {!expert && tasks.length > 8 && (
            <button type="button" onClick={() => setAll((v) => !v)} className="w-full border-t border-line px-5 py-2 text-left text-[12.5px] font-semibold text-accent hover:bg-surface-2">
              {all ? 'Show fewer' : `Show all ${tasks.length} tasks`}
            </button>
          )}
        </Card>
      )}
      {(tickets.length > 0 || arch?.document) && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px]">
          {arch?.document && /^https?:\/\//i.test(arch.document) && (
            <span className="mr-2"><b className="text-ink">Design:</b> <ExtLink href={arch.document}>read the architecture</ExtLink> <span className="text-muted">({flow?.architecture?.approved ? 'approved' : 'waiting for approval'})</span></span>
          )}
          {tickets.map((c) => {
            const st = flow?.jira?.status?.[c.key];
            const label = `${c.key}${st?.status ? ` · ${st.status}` : ''}${st?.assignee ? ` · ${st.assignee}` : ''}`;
            return (
              <Badge key={c.key} tone="neutral" icon={<Ticket size={12} />}>
                {c.url && /^https?:\/\//i.test(c.url) ? <a href={c.url} target="_blank" rel="noopener noreferrer" className="hover:underline">{label}</a> : label}
              </Badge>
            );
          })}
        </div>
      )}
    </Section>
  );
}

const AGENTS = TEAM_AGENTS.filter((a) => a.id !== 'poa');

/** Expert view: send a command to one agent (status, pause, resume, retry, cancel). POA passes it on and records it. */
function AgentCommand({ rid }: { rid: string }) {
  const { act, busy } = useLiveAction(rid);
  const user = useLive((s) => s.user);
  const [to, setTo] = useState(AGENTS[1]?.id ?? 'architecture');
  const [action, setAction] = useState('status');
  const [task, setTask] = useState('');
  return (
    <Card className="mt-3">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => poa.command(rid, to, action, task.trim(), `from FlightDeck by ${user || 'a person'}`), `Sent “${action}” to the ${agentName(to)}`);
        }}
      >
        <label className="text-[12.5px] font-semibold text-ink-2">Agent
          <select value={to} onChange={(e) => setTo(e.target.value)} className={cn(inputClass, 'mt-1 w-48')}>
            {AGENTS.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        <label className="text-[12.5px] font-semibold text-ink-2">Command
          <select value={action} onChange={(e) => setAction(e.target.value)} className={cn(inputClass, 'mt-1 w-40')}>
            <option value="status">Ask for status</option>
            <option value="pause">Pause</option>
            <option value="resume">Resume</option>
            <option value="retry">Retry</option>
            <option value="cancel">Cancel</option>
          </select>
        </label>
        <label className="text-[12.5px] font-semibold text-ink-2">Task (optional)
          <input value={task} onChange={(e) => setTask(e.target.value)} placeholder="e.g. LP-1" className={cn(inputClass, 'mt-1 w-32')} />
        </label>
        <Button type="submit" icon={<Send size={14} />} disabled={busy}>Send</Button>
      </form>
    </Card>
  );
}
