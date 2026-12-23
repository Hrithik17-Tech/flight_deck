import { Check, Clock, History, Info, MessageSquareWarning, UserRound, XCircle } from 'lucide-react';
import { useState } from 'react';
import type { PoaEvent, PoaQuestion } from '../../integrations/poaApi';
import { Card, CardHeader } from '../../ui/Card';
import { cn } from '../../ui/cn';
import { Section } from '../../ui/Layout';
import { historyText, JOURNEY, journeyIndex, kindLabel, lastFeedback, since } from './poaWords';

/**
 * Where a request is and what happened to it, for the person who asked and everyone following it: the six steps,
 * what happens now and next and who acts, who it waits on by name, the feedback or the reason it was cancelled,
 * and its history. Everything comes from the server: POA's status and questions, and FlightDeck's own records.
 */

/** The status before a cancel or a stop: the step the request had reached. */
function reachedBefore(history: readonly PoaEvent[]): string {
  const moved = history.filter((e) => e.kind === 'moved' && !['CANCELLED', 'FAILED'].includes(e.decision));
  return moved[moved.length - 1]?.decision ?? '';
}

export function Journey({ status, history }: { status: string; history: readonly PoaEvent[] }) {
  const stopped = status === 'CANCELLED' || status === 'FAILED';
  const at = journeyIndex(status, reachedBefore(history));
  const done = ['COMPLETED', 'DELIVERED', 'DEPLOYED'].includes(status);
  return (
    <ol className="grid grid-cols-3 gap-2 sm:grid-cols-6" aria-label="Where the request is" data-testid="poa-journey">
      {JOURNEY.map((s, i) => {
        const passed = i < at || (done && i === at);
        const now = i === at && !done;
        return (
          <li key={s.key} aria-current={now ? 'step' : undefined}
            className={cn('rounded-lg border px-2.5 py-2 text-[12px]',
              passed && 'border-[var(--good,#16a34a)]/40 bg-[var(--good,#16a34a)]/5',
              now && !stopped && 'border-[var(--accent)] bg-[var(--accent)]/5 font-semibold',
              now && stopped && 'border-[var(--line)] bg-[var(--surface-2)]',
              !passed && !now && 'border-[var(--line)] text-[var(--muted)]')}>
            <span className="flex items-center gap-1">
              {passed ? <Check size={12} className="text-[var(--good,#16a34a)]" /> : now && stopped ? <XCircle size={12} /> : now ? <Clock size={12} className="text-[var(--accent)]" /> : <span className="w-3 text-center">{i + 1}</span>}
              {s.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Now and next, in plain words: what happens in this step and who acts; then what comes after. */
export function NextUp({ status, history }: { status: string; history: readonly PoaEvent[] }) {
  if (['COMPLETED', 'DELIVERED', 'DEPLOYED', 'CANCELLED'].includes(status)) return null;
  const at = journeyIndex(status, reachedBefore(history));
  const now = JOURNEY[at]!;
  const next = JOURNEY[at + 1];
  return (
    <div className="mt-3 grid gap-2 text-[13px] md:grid-cols-2" data-testid="poa-next-up">
      <p className="rounded-lg bg-[var(--surface-2)] px-3 py-2"><span className="font-semibold">Now · {now.label}.</span> {now.what}</p>
      {next && <p className="rounded-lg bg-[var(--surface-2)] px-3 py-2 text-[var(--muted)]"><span className="font-semibold text-[var(--fg)]">Next · {next.label}.</span> {next.what}</p>}
    </div>
  );
}

/** Who the request waits on, by name, one line per kind of question; "you" when it is this person. */
export function WaitingOn({ questions, me }: { questions: readonly PoaQuestion[]; me: string }) {
  const kinds = new Map<string, { label: string; people: string[]; mine: boolean; who: string; n: number }>();
  for (const q of questions) {
    const k = kinds.get(q.kind) ?? { label: kindLabel(q.kind), people: q.people, mine: false, who: q.who, n: 0 };
    k.mine ||= q.canAnswer;
    k.n += 1;
    kinds.set(q.kind, k);
  }
  if (kinds.size === 0) return null;
  return (
    <ul className="mt-3 space-y-1.5" data-testid="poa-waiting-on">
      {[...kinds.entries()].map(([kind, k]) => (
        <li key={kind} className="flex flex-wrap items-start gap-2 text-[13px]">
          <UserRound size={14} className="mt-0.5 text-[var(--accent)]" />
          <span className="font-medium">{k.label}{k.n > 1 ? ` (${k.n})` : ''}:</span>
          <span className="text-[var(--muted)]">
            waits on {k.people.length ? k.people.map((p) => (p === me ? 'you' : p)).join(', ') : k.who}
            {k.mine && !k.people.includes(me) ? ' (you may too)' : ''}
            {k.people.length ? ` · ${k.who}` : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Why the request stopped (cancel, with who and why), or the feedback POA is working from (a rejected plan...). */
export function Outcome({ status, history }: { status: string; history: readonly PoaEvent[] }) {
  if (status === 'CANCELLED') {
    const c = [...history].reverse().find((e) => e.kind === 'cancelled');
    return (
      <Card data-testid="poa-cancelled">
        <CardHeader eyebrow="Cancelled" title={c ? `Cancelled by ${c.actorName} · ${since(c.at)}` : 'This request was cancelled'} />
        <p className="mt-1 text-[13.5px]">{c?.note ? <>Reason: {c.note}</> : 'It was cancelled outside these screens (in Open WebUI), so the reason is not shown here.'}</p>
        <p className="mt-2 text-[12.5px] text-[var(--muted)]">Nothing more happens to it. To try again, raise a new request, and say what changed.</p>
      </Card>
    );
  }
  const f = lastFeedback(history);
  const after = f ? history.filter((e) => e.at > f.at && e.kind === 'decided' && e.questionKind === f.questionKind && e.decision === 'approve') : [];
  if (!f || after.length) {
    return null;
  }
  return (
    <Card data-testid="poa-feedback">
      <p className="flex items-start gap-2 text-[13.5px]">
        <MessageSquareWarning size={16} className="mt-0.5 shrink-0 text-[var(--warn,#d97706)]" />
        <span>
          <span className="font-semibold">{f.actorName} {f.decision === 'reject' ? 'rejected' : 'asked for changes to'} “{kindLabel(f.questionKind)}” {since(f.at)}.</span>{' '}
          Their feedback: <span className="whitespace-pre-line">{f.note}</span>
          <span className="mt-1 block text-[12.5px] text-[var(--muted)]">FlightDeck works from this and brings it back for approval.</span>
        </span>
      </p>
    </Card>
  );
}

/** Everything that happened, newest first: who did what, with their words. */
export function HistoryList({ history }: { history: readonly PoaEvent[] }) {
  const [all, setAll] = useState(false);
  if (history.length === 0) return null;
  const newest = [...history].reverse();
  const shown = all ? newest : newest.slice(0, 8);
  return (
    <Section title={<span className="inline-flex items-center gap-2"><History size={17} className="text-accent" aria-hidden="true" />What happened</span>}
      subtitle="Who did what, with their words. FlightDeck’s own steps too.">
      <Card padded={false}>
        <ol className="divide-y divide-[var(--line)]" data-testid="poa-history">
          {shown.map((e) => {
            const t = historyText(e);
            return (
              <li key={e.id} className="flex gap-3 px-4 py-3">
                <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full',
                  e.kind === 'cancelled' || e.decision === 'reject' ? 'bg-[var(--bad,#dc2626)]'
                    : e.decision === 'approve' ? 'bg-[var(--good,#16a34a)]' : e.kind === 'moved' ? 'bg-[var(--muted)]' : 'bg-[var(--accent)]')} />
                <div className="min-w-0 flex-1">
                  <p className="text-[13.5px] font-medium">{t.title}</p>
                  {t.detail && <p className="mt-0.5 whitespace-pre-line text-[12.5px] text-[var(--muted)]">{t.detail}</p>}
                </div>
                <time className="shrink-0 text-[12px] text-[var(--muted)]" dateTime={e.at} title={new Date(e.at).toLocaleString()}>{since(e.at)}</time>
              </li>
            );
          })}
        </ol>
        {newest.length > 8 && (
          <button type="button" className="w-full border-t border-[var(--line)] px-4 py-2 text-[12.5px] font-semibold text-[var(--accent)]" onClick={() => setAll(!all)}>
            {all ? 'Show the latest only' : `Show all ${newest.length}`}
          </button>
        )}
      </Card>
    </Section>
  );
}

/** How a request moves, for the list page: the six steps and who acts in each. */
export function HowItWorks() {
  const [open, setOpen] = useState(false);
  return (
    <Card data-testid="poa-how-it-works">
      <button type="button" className="flex w-full items-center gap-2 text-left text-[13.5px] font-semibold" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Info size={15} className="text-[var(--accent)]" /> How a request moves, and who acts
        <span className="ml-auto text-[12px] font-normal text-[var(--muted)]">{open ? 'Hide' : 'Show'}</span>
      </button>
      {open && (
        <ol className="mt-3 space-y-2">
          {JOURNEY.map((s, i) => (
            <li key={s.key} className="flex gap-3 text-[13px]">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)]/10 text-[11px] font-semibold text-[var(--accent)]">{i + 1}</span>
              <span><span className="font-semibold">{s.label}.</span> {s.what}</span>
            </li>
          ))}
          <li className="pt-1 text-[12.5px] text-[var(--muted)]">
            Whoever has to act next is told in FlightDeck (a note and the number on Approvals). The person who asked is told when someone decides or POA moves it on,
            and can see here at any time where it is, who it waits on, and any feedback or the reason it was cancelled.
          </li>
        </ol>
      )}
    </Card>
  );
}
