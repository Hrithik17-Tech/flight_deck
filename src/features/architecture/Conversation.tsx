import { AlertTriangle, Bot, FileText, Gavel, MessagesSquare, UserRound } from 'lucide-react';
import type { ReactNode } from 'react';
import { DECISION_WORDS } from '../../domain/architecture';
import type { ArchEvent } from '../../integrations/architectureApi';
import { cn } from '../../ui/cn';
import { Markdown } from './Markdown';

function Row({ icon, who, tone, children }: { icon: ReactNode; who: string; tone?: 'agent' | 'person' | 'bad'; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span
        className={cn(
          'mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl',
          tone === 'person' ? 'bg-[color-mix(in_srgb,var(--person)_14%,transparent)] text-ink' : tone === 'bad' ? 'bg-[color-mix(in_srgb,var(--bad)_12%,transparent)] text-bad-ink' : 'bg-surface-3 text-ink-2',
        )}
        aria-hidden="true"
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[12px] font-bold uppercase tracking-[0.08em] text-muted">{who}</div>
        <div className="text-[13.5px] text-ink-2">{children}</div>
      </div>
    </li>
  );
}

function answerText(a: { id: string; selected: string[]; other?: string }): string {
  return [...a.selected, ...(a.other ? [`“${a.other}”`] : [])].join(', ') || '(no answer)';
}

/** The whole run as it happened: what the agent said and asked, what people answered and decided. */
export function Conversation({ events }: { events: ArchEvent[] }) {
  if (events.length === 0) return <p className="text-[13.5px] text-muted">Nothing yet: the agent is reading the requirements.</p>;
  return (
    <ol className="space-y-4" data-testid="arch-conversation">
      {events.map((e, i) => {
        switch (e.type) {
          case 'text':
            return (
              <Row key={i} icon={<Bot size={15} />} who="Architecture Agent" tone="agent">
                <Markdown text={e.text} />
              </Row>
            );
          case 'questions':
            return (
              <Row key={i} icon={<MessagesSquare size={15} />} who={e.round.kind === 'readback' ? 'Agent · readback' : 'Agent · questions'}>
                <span className="font-semibold text-ink">{e.round.title || 'A round of questions'}</span>: {e.round.questions.map((q) => q.header || q.id).join(' · ')}
              </Row>
            );
          case 'answers':
            return (
              <Row key={i} icon={<UserRound size={15} />} who="Answered" tone="person">
                <ul className="space-y-0.5">
                  {e.answers.map((a) => (
                    <li key={a.id}>
                      <span className="font-mono text-[12px] text-faint">{a.id}</span> {answerText(a)}
                    </li>
                  ))}
                </ul>
              </Row>
            );
          case 'user':
            return (
              <Row key={i} icon={<UserRound size={15} />} who="Asked for a change" tone="person">
                {e.text}
              </Row>
            );
          case 'document':
            return (
              <Row key={i} icon={<FileText size={15} />} who="Agent · document">
                Wrote version {e.version}{e.filename ? ` (${e.filename})` : ''}.
              </Row>
            );
          case 'approval':
            return (
              <Row key={i} icon={<Gavel size={15} />} who="H2 · Tech sign-off" tone="person">
                {DECISION_WORDS[e.decision].label} by {e.decidedBy}
                {e.comment ? `: “${e.comment}”` : '.'}
              </Row>
            );
          default:
            return (
              <Row key={i} icon={<AlertTriangle size={15} />} who="The agent stopped" tone="bad">
                {e.text}
              </Row>
            );
        }
      })}
    </ol>
  );
}

/** The agent's words since the last thing a person did: what it says with the round it asks now. */
export function latestAgentText(events: readonly ArchEvent[]): string | null {
  const lastPerson = events.reduce((at, e, i) => (e.type === 'answers' || e.type === 'user' ? i : at), -1);
  const texts = events.slice(lastPerson + 1).flatMap((e) => (e.type === 'text' ? [e.text] : []));
  return texts.length ? texts.join('\n\n') : null;
}
