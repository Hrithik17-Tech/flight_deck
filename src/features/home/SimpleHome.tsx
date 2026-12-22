import { ArrowRight, Bot, Bug, CircleHelp, PenLine, Shuffle, Sparkles } from 'lucide-react';
import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { STEPS } from '../../domain/pipeline';
import { fmtDay, istParts } from '../../domain/time';
import type { RequestItem } from '../../domain/types';
import { SimpleFold } from '../../components/SimpleFold';
import { activeCountsKey, isLiveAgent, parseCounts } from '../crew/crewHelpers';
import { useCan, useNames, useNow, usePersona, usePlain } from '../../store/hooks';
import { isOpenRequest, waitingOn } from '../../store/selectors';
import { useStore } from '../../store/useStore';
import { Button, LinkButton } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { cn } from '../../ui/cn';
import { TimeAgo } from '../../ui/Layout';
import { ProgressBar } from '../../ui/Meters';
import { isClosed, stepIndex } from '../requests/shared/requestHelpers';
import { greetingFor, useInbox, useKpis } from './homeHooks';
import { NextMission } from './NextMission';
import { RolePanel } from './RolePanel';
import { targetOf } from './WaitingForYou';
import type { InboxItem } from '../../store/selectors';
import { WhileAway } from './WhileAway';
import { PoaWaitingSection } from '../poa/PoaWaiting';
import { usePoaWaitingCount } from '../poa/usePoaWaiting';

/**
 * Simple view's Home: one sentence that says what needs you, a few big cards with one button each,
 * and your requests as a short list. Everything else for the role is folded away.
 */

type PillTone = 'warn' | 'accent' | 'good' | 'muted';

const PILL: Record<PillTone, string> = {
  warn: 'text-warn-ink bg-[color-mix(in_srgb,var(--warn)_16%,transparent)]',
  accent: 'text-ink bg-accent-soft',
  good: 'text-good-ink bg-[color-mix(in_srgb,var(--good)_14%,transparent)]',
  muted: 'text-muted bg-surface-3',
};

/** A small status pill: a dot and a word or two. Never wraps. */
export function Pill({ tone, children }: { tone: PillTone; children: string }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-semibold whitespace-nowrap', PILL[tone])}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
      {children}
    </span>
  );
}

function requestPill(r: RequestItem): { tone: PillTone; word: string } {
  if (isClosed(r)) return { tone: 'good', word: r.status === 'closed' ? 'Delivered' : 'Not taken' };
  if (r.stepState === 'question') return { tone: 'warn', word: 'A question' };
  if (r.stepState === 'hold') return { tone: 'muted', word: 'On hold' };
  if (STEPS[stepIndex(r.stepId)]?.kind === 'gate') return { tone: 'accent', word: 'Waiting for a yes' };
  return { tone: 'accent', word: 'In progress' };
}

const KIND_ICON = { bug: Bug, question: CircleHelp, change: Shuffle } as const;

function RequestRow({ r }: { r: RequestItem }) {
  const names = useNames();
  const plain = usePlain();
  const pill = requestPill(r);
  const done = isClosed(r);
  const progress = done ? 1 : (stepIndex(r.stepId) + 1) / STEPS.length;
  const I = KIND_ICON[r.kind];
  return (
    <li>
      <Link to={`/requests/${r.id}`} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3.5 rounded-xl px-2 py-3 transition-colors hover:bg-surface-2">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-line bg-surface text-accent shadow-card">
          <I size={17} aria-hidden="true" />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[15px] font-semibold text-ink">{r.title}</span>
          <span className="block truncate text-[13px] text-muted">{done ? r.outcome ?? 'Finished' : plain(waitingOn(r, names).text)}</span>
          {!done && <ProgressBar className="mt-2" value={progress} height={5} label={`${r.title}: ${Math.round(progress * 100)}% of the way`} />}
        </span>
        <Pill tone={pill.tone}>{pill.word}</Pill>
      </Link>
    </li>
  );
}

const GATE_TODO: Record<string, [string, string]> = {
  H0: ['Pick', 'We found several things in your message. Tick the ones you want done.'],
  H1: ['Decide', 'Decide whether to take this on. The research is already done.'],
  H2: ['Review', 'Look at the plan and the clickable mockup, then approve or ask for changes.'],
  H3: ['Choose', 'Choose who builds it: you, or the Coding agent with you checking.'],
  H4: ['Review', 'Check a colleague’s code. You can’t approve your own.'],
  H5: ['Try it', 'It’s ready to try. Follow the short guide, then say if it works.'],
  H6: ['Decide', 'Say yes to putting it live. A way back is ready if needed.'],
};

const KIND_TODO: Record<InboxItem['kind'], [string, string]> = {
  gate: ['Open', 'It waits for your yes.'],
  pick: GATE_TODO.H0,
  question: ['Answer', 'An agent asked you instead of guessing. The rest keeps moving.'],
  confirm: ['Confirm', 'The Coding agent repeated its plan back. Confirm it to start.'],
  command: ['Decide', 'An agent wants to do something that needs your yes.'],
  topup: ['Decide', 'A department asks for more AI budget.'],
  lesson: ['Review', 'A lesson the agents learned waits for your approval.'],
  card: ['Review', 'A description of a data table waits for your approval.'],
};

/** What a to-do says: the request's name, what to do in one sentence, and a one-word button. */
export function todoText(item: InboxItem, requestTitle?: string): { heading: string; what: string; verb: string; key?: string } {
  const [verb, what] = item.kind === 'gate' && item.gate ? GATE_TODO[item.gate] ?? KIND_TODO.gate : KIND_TODO[item.kind];
  const key = item.detail.split(' · ')[0];
  return { heading: requestTitle ?? item.title, what, verb, key: requestTitle ? key : undefined };
}

function TodoCard({ item, first }: { item: InboxItem; first: boolean }) {
  const navigate = useNavigate();
  const plain = usePlain();
  const request = useStore((s) => (item.requestId ? s.sim.requests.find((r) => r.id === item.requestId) : undefined));
  const t = todoText(item, request?.title);
  const to = targetOf(item);
  const dueAt = item.dueAt;
  return (
    <Card interactive className="flex flex-col" onClick={() => navigate(to)}>
      <div className="flex items-center justify-between gap-2">
        <Pill tone="warn">Waiting for you</Pill>
        {dueAt && (
          <span className="text-[12.5px] text-muted">
            due <TimeAgo at={dueAt} />
          </span>
        )}
      </div>
      <h3 className="mt-3.5 font-display text-[21px] leading-snug font-bold text-ink">{plain(t.heading)}</h3>
      <p className="mt-1.5 mb-4 flex-1 text-[14.5px] text-ink-2">{t.what}</p>
      <div className="flex items-center gap-3">
        <Button variant={first ? 'primary' : 'secondary'} iconRight={<ArrowRight size={15} />} onClick={(e) => { e.stopPropagation(); navigate(to); }}>
          {t.verb}
        </Button>
        {t.key && <span className="font-mono text-[12px] text-faint">{t.key}</span>}
      </div>
    </Card>
  );
}

function AllClear() {
  return (
    <Card className="flex flex-col justify-center">
      <Pill tone="good">All clear</Pill>
      <h3 className="mt-3.5 font-display text-[21px] font-bold text-ink">Nothing needs you right now</h3>
      <p className="mt-1 text-[14px] text-muted">Agents keep working. When something needs a person, it shows up here first.</p>
    </Card>
  );
}

function AgentsAtWork() {
  const agents = useStore((s) => s.sim.agents);
  const countsKey = useStore((s) => activeCountsKey(s.sim));
  const rows = useMemo(() => {
    const counts = parseCounts(countsKey);
    return agents
      .filter((a) => isLiveAgent(a) && a.status !== 'draft')
      .map((a) => ({ id: a.id, name: a.name, jobs: counts[a.id] ?? 0, paused: a.status === 'paused' }))
      .sort((a, b) => b.jobs - a.jobs)
      .slice(0, 5);
  }, [agents, countsKey]);
  const live = agents.filter((a) => a.status === 'live').length;
  return (
    <Card>
      <div className="mb-2 flex items-center gap-2">
        <Bot size={17} className="text-accent" aria-hidden="true" />
        <h3 className="font-display text-[16.5px] font-bold text-ink">Agents at work</h3>
        <span className="ml-auto text-[12.5px] text-muted">{live} on the floor</span>
      </div>
      <ul>
        {rows.map((a) => (
          <li key={a.id} className="flex items-center gap-3 border-t border-line py-2.5 first:border-t-0">
            <span className={cn('h-2.5 w-2.5 rounded-full', a.paused ? 'bg-faint' : 'bg-good')} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-ink">{a.name}</span>
            <span className="text-[12.5px] text-muted">{a.paused ? 'paused' : a.jobs ? `${a.jobs} job${a.jobs > 1 ? 's' : ''}` : 'ready'}</span>
          </li>
        ))}
      </ul>
      <Link to="/crew" className="mt-2 inline-flex items-center gap-1 text-[13px] font-semibold text-accent hover:underline">
        See the whole crew <ArrowRight size={13} aria-hidden="true" />
      </Link>
    </Card>
  );
}

function useMyRequests(): { title: string; list: RequestItem[] } {
  const persona = usePersona();
  const requests = useStore((s) => s.sim.requests);
  return useMemo(() => {
    const byDue = (a: RequestItem, b: RequestItem) => Number(isOpenRequest(b)) - Number(isOpenRequest(a)) || a.dueAt - b.dueAt;
    if (persona.role === 'requester') return { title: 'Your requests', list: requests.filter((r) => r.requesterId === persona.id).sort(byDue) };
    const near = requests.filter((r) => isOpenRequest(r) && (r.touchedBy.includes(persona.id) || r.builderId === persona.id || r.focus));
    return { title: 'Requests to keep an eye on', list: (near.length ? near : requests.filter(isOpenRequest)).sort(byDue) };
  }, [persona, requests]);
}

export function SimpleHome() {
  const persona = usePersona();
  const now = useNow();
  const inbox = useInbox();
  const k = useKpis();
  const canRaise = useCan('request.create');
  const mine = useMyRequests();
  const todo = inbox.filter((i) => i.canAct);
  const first = persona.name.split(' ')[0];
  const n = todo.length + usePoaWaitingCount();
  return (
    <div className="space-y-5">
      <header>
        <div className="text-[12px] font-bold tracking-[0.12em] text-accent uppercase">
          {greetingFor(istParts(now).hour)} · {fmtDay(now)}
        </div>
        <h1 className="mt-1 font-display text-[clamp(30px,4vw,44px)] leading-[1.05] font-extrabold tracking-[-0.02em] text-ink">
          Welcome back, <span className="text-accent">{first}</span>
        </h1>
        <p className="mt-2 text-[16px] text-muted">
          {n === 0 ? 'Nothing needs you right now.' : `${n === 1 ? 'One thing needs' : `${n} things need`} you today.`} Everything else is moving on its own.
        </p>
      </header>

      <PoaWaitingSection limit={4} quiet />

      <div className="grid gap-4 lg:grid-cols-3">
        {todo.length === 0 && <AllClear />}
        {todo.slice(0, 2).map((item, i) => (
          <TodoCard key={item.id} item={item} first={i === 0} />
        ))}
        {todo.length === 1 && canRaise && (
          <Card className="flex flex-col">
            <Sparkles size={20} className="text-accent" aria-hidden="true" />
            <h3 className="mt-3 font-display text-[21px] font-bold text-ink">Ask for something new</h3>
            <p className="mt-1 mb-4 flex-1 text-[14px] text-muted">Write it the way you would message a colleague. Personal details are removed for you.</p>
            <LinkButton to="/requests/new" icon={<PenLine size={15} />} className="self-start">New request</LinkButton>
          </Card>
        )}
        <AgentsAtWork />
      </div>
      {todo.length > 2 && (
        <p className="-mt-1 text-[13.5px] text-muted">
          And {todo.length - 2} more.{' '}
          <Link to="/approvals" className="font-semibold text-accent hover:underline">See them all in Approvals</Link>
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Card>
          <div className="mb-1 flex items-center gap-2">
            <h3 className="font-display text-[16.5px] font-bold text-ink">{mine.title}</h3>
            <Link to="/requests" className="ml-auto text-[13px] font-semibold text-accent hover:underline">All requests</Link>
          </div>
          {mine.list.length === 0 ? (
            <p className="py-6 text-center text-[14px] text-muted">Nothing here yet.</p>
          ) : (
            <ul className="divide-y divide-line">
              {mine.list.slice(0, 4).map((r) => <RequestRow key={r.id} r={r} />)}
            </ul>
          )}
        </Card>
        <div className="grid gap-4">
          {canRaise && todo.length !== 1 && (
            <Card className="flex flex-col">
              <h3 className="flex items-center gap-2 font-display text-[16.5px] font-bold text-ink">
                <Sparkles size={17} className="text-accent" aria-hidden="true" /> Ask for something
              </h3>
              <p className="mt-1 mb-4 text-[14px] text-muted">Write it the way you would message a colleague. You can also email it or use Google Chat.</p>
              <LinkButton to="/requests/new" variant="primary" icon={<PenLine size={15} />} className="w-full">New request</LinkButton>
            </Card>
          )}
          <Card className="grid grid-cols-2 gap-4">
            <div>
              <div className="font-display text-[32px] leading-none font-extrabold text-ink tabular-nums">{k.open}</div>
              <div className="mt-1.5 text-[13px] text-muted">requests moving now</div>
            </div>
            <div>
              <div className="font-display text-[32px] leading-none font-extrabold text-ink tabular-nums">
                {k.avgAgeDays.toFixed(1)}
                <span className="text-[17px] font-semibold text-muted"> days</span>
              </div>
              <div className="mt-1.5 text-[13px] text-muted">average wait, target ≤10</div>
            </div>
          </Card>
        </div>
      </div>

      <SimpleFold title="More for your role" summary="Your role’s own panels, what happened overnight and your next mission.">
        <div className="grid gap-4 xl:grid-cols-12">
          <div className="xl:col-span-8">
            <RolePanel />
          </div>
          <div className="space-y-4 xl:col-span-4">
            <NextMission />
            <WhileAway />
          </div>
        </div>
      </SimpleFold>
    </div>
  );
}
