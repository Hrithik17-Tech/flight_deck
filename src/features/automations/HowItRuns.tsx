import { BookLock, Eye, Send, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { listJoin, lowerFirst, roleWord } from '../../domain/automations';
import { LEVELS } from '../../domain/levels';
import type { Level, Role } from '../../domain/types';
import { LevelBadge } from '../../components/badges';
import { useNames } from '../../store/hooks';
import { ActorAvatar } from '../../ui/Avatar';
import { cn } from '../../ui/cn';

export interface RunShape {
  source: string;
  agentId: string;
  subagentId?: string;
  actionLabel: string;
  level: Level;
  mode: 'do' | 'do_tell' | 'ask';
  tell: Role[];
  undo?: string;
  ownerName?: string;
}

function Step({ n, title, icon, children, last, vertical }: { n: number; title: string; icon: ReactNode; children: ReactNode; last?: boolean; vertical?: boolean }) {
  return (
    <li className={cn('relative flex min-w-0 flex-1 gap-3', !vertical && 'lg:flex-col lg:gap-2')}>
      {!last && !vertical && <span className="absolute top-4 left-4 hidden h-0.5 w-full bg-line lg:block" aria-hidden="true" />}
      <span className="relative z-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-[12px] font-bold text-ink shadow-card">
        {icon}
        <span className="sr-only">Step {n}</span>
      </span>
      <div className="min-w-0 pr-3">
        <div className="text-[12px] font-bold uppercase tracking-[0.08em] text-faint">{title}</div>
        <div className="mt-0.5 text-[13px] leading-snug text-ink-2">{children}</div>
      </div>
    </li>
  );
}

function checkText(r: RunShape): string {
  if (r.mode === 'do') return 'Nothing running changes, so nobody needs to say yes.';
  if (r.mode === 'do_tell') return `${r.ownerName ?? 'Its owner'} said yes once, in advance.`;
  return `It waits: ${LEVELS[r.level].who.replace(/\.$/, '')}.`;
}

/** Who does what in one run: Flight Control watches, an agent acts, Messenger tells, the black box records. */
export function HowItRuns({ run, className, vertical }: { run: RunShape; className?: string; vertical?: boolean }) {
  const names = useNames();
  const agent = run.agentId === 'fc' ? 'Flight Control' : names[run.agentId] ?? `${run.agentId} agent`;
  const sub = run.subagentId ? names[run.subagentId] : undefined;
  return (
    <ol className={cn('flex flex-col gap-4', !vertical && 'lg:flex-row lg:gap-0', className)} aria-label="How a run works">
      <Step vertical={vertical} n={1} title="Watch" icon={<Eye size={15} aria-hidden="true" />}>
        <b className="text-ink">Flight Control</b> (plain rules, no AI) watches {run.source}.
      </Step>
      <Step vertical={vertical} n={2} title="Check" icon={<ShieldCheck size={15} aria-hidden="true" />}>
        <span className="mr-1 align-middle"><LevelBadge level={run.level} /></span> {checkText(run)}
      </Step>
      <Step vertical={vertical} n={3} title="Act" icon={<ActorAvatar id={run.agentId} size="xs" />}>
        The <b className="text-ink">{agent}</b>
        {run.mode === 'ask'
          ? <> gathers the evidence and gets ready to {lowerFirst(run.actionLabel)}; it acts only after the yes</>
          : <> reads the job back, then does it: {lowerFirst(run.actionLabel)}</>}
        {sub ? <> (with <b className="text-ink">{sub}</b>)</> : null}.
      </Step>
      <Step vertical={vertical} n={4} title="Tell" icon={<Send size={14} aria-hidden="true" />}>
        {run.tell.length ? <><b className="text-ink">Messenger</b> tells {listJoin(run.tell.map(roleWord))} on Google Chat</> : <>Nobody is messaged; the result shows in FlightDeck</>}
        {run.mode === 'do_tell' && run.undo ? <>, with an <b className="text-ink">Undo</b> ({lowerFirst(run.undo)}).</> : '.'}
      </Step>
      <Step vertical={vertical} n={5} title="Record" icon={<BookLock size={14} aria-hidden="true" />} last>
        Every run, real or test, goes into the <b className="text-ink">black box</b>.
      </Step>
    </ol>
  );
}
