import { Bot, Inbox, Moon, PenLine, Sun, UserRound } from 'lucide-react';
import { ROLES } from '../../domain/roles';
import { isOfficeHours, istParts } from '../../domain/time';
import { useCan, useMyName, useNow, usePersona, usePlain } from '../../store/hooks';
import { LinkButton } from '../../ui/Button';
import { PersonAvatar } from '../../ui/Avatar';
import { greetingFor, useInbox, useKpis } from './homeHooks';

export function Greeting() {
  const persona = usePersona();
  const now = useNow();
  const inbox = useInbox();
  const k = useKpis();
  const canRaise = useCan('request.create');
  const plain = usePlain();
  const actionable = inbox.filter((i) => i.canAct).length;
  const office = isOfficeHours(now);
  const first = useMyName().split(' ')[0];
  return (
    <header className="mb-6 flex flex-wrap items-end gap-4">
      <div className="flex min-w-0 flex-1 items-center gap-4">
        <PersonAvatar id={persona.id} size="xl" className="hidden sm:inline-flex" />
        <div className="min-w-0">
          <div className="text-[12px] font-bold tracking-[0.12em] text-accent uppercase">My deck · {ROLES[persona.role].label}</div>
          <h1 className="font-display text-[clamp(28px,3.4vw,42px)] leading-[1.02] font-extrabold tracking-[-0.02em] text-ink">
            {greetingFor(istParts(now).hour)}, {first}.
          </h1>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px] text-ink-2" aria-live="polite">
            <span className="inline-flex items-center gap-1.5">
              <Inbox size={15} className="text-person" aria-hidden="true" />
              {actionable === 0 ? 'Nothing waits for you' : `${actionable} decision${actionable === 1 ? '' : 's'} wait${actionable === 1 ? 's' : ''} for you`}
            </span>
            <span className="text-faint" aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1.5">
              <Bot size={15} className="text-agent" aria-hidden="true" />
              {k.agentsWorking} agent step{k.agentsWorking === 1 ? '' : 's'} running
            </span>
            <span className="text-faint" aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1.5">
              {office ? <Sun size={15} aria-hidden="true" /> : <Moon size={15} aria-hidden="true" />}
              {office ? 'Office hours: people decide, agents work' : 'After hours: agents keep working, your decisions wait for the morning list'}
            </span>
          </p>
          <p className="mt-1 max-w-[80ch] text-[13px] text-muted">
            <UserRound size={13} className="mr-1 inline align-[-2px]" aria-hidden="true" />
            {plain(ROLES[persona.role].does)}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {actionable > 0 && (
          <LinkButton to="/approvals" variant="primary" icon={<Inbox size={16} />}>
            Open my approvals ({actionable})
          </LinkButton>
        )}
        {canRaise && (
          <LinkButton to="/requests/new" icon={<PenLine size={16} />}>
            New request
          </LinkButton>
        )}
      </div>
    </header>
  );
}
