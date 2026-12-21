import { Check, ListChecks, Loader2, MessagesSquare, Send, Star } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { answersFrom, defaultPicks, PHASES, setOther, togglePick, type Picks } from '../../domain/architecture';
import type { ArchRound, GivenAnswer } from '../../integrations/architectureApi';
import { useExpert } from '../../store/hooks';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card, CardHeader } from '../../ui/Card';
import { inputClass } from '../../ui/Controls';
import { cn } from '../../ui/cn';

/** The five phases as a thin track: done, now, still to come. */
export function PhaseTrack({ phase }: { phase: number }) {
  return (
    <ol className="grid grid-cols-5 gap-1.5" aria-label={`Phase ${Math.min(phase + 1, PHASES.length)} of ${PHASES.length}`} data-testid="arch-phases">
      {PHASES.map((p, i) => {
        const done = i < phase;
        const now = i === phase;
        return (
          <li key={p.id} className="min-w-0" aria-current={now ? 'step' : undefined}>
            <span
              className={cn('block h-1.5 rounded-full', now && 'animate-pulse-soft')}
              style={{ background: done ? (p.id === 'signoff' ? 'var(--person)' : 'var(--build)') : now ? 'color-mix(in srgb, var(--build) 45%, transparent)' : 'var(--line-2)' }}
            />
            <span className={cn('mt-1.5 block truncate text-[12px] font-semibold', done || now ? 'text-ink' : 'text-muted')}>{p.label}</span>
            <span className="hidden truncate text-[11.5px] text-muted sm:block">{p.plain}</span>
          </li>
        );
      })}
    </ol>
  );
}

interface QuestionRoundProps {
  round: ArchRound;
  /** Each new round resets the picks. */
  roundKey: string;
  disabled: boolean;
  sending: boolean;
  onSend: (answers: GivenAnswer[]) => Promise<boolean>;
}

/**
 * One interview round (or the readback), as the agent sent it: each question with its options,
 * recommended first and already picked, plus "your own answer". Nothing is decided for the person.
 */
export function QuestionRound({ round, roundKey, disabled, sending, onSend }: QuestionRoundProps) {
  const expert = useExpert();
  const [picks, setPicks] = useState<Picks>(() => defaultPicks(round));
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    setPicks(defaultPicks(round));
    setProblem(null);
    // A new round from the agent: start again from its recommendations.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roundKey]);

  const readback = round.kind === 'readback';
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = answersFrom(round, picks);
    if (!r.ok) {
      setProblem(`Answer “${r.missing}” first.`);
      return;
    }
    setProblem(null);
    await onSend(r.answers);
  };

  return (
    <Card accent="var(--person)" data-testid="arch-round">
      <CardHeader
        icon={readback ? <ListChecks size={18} /> : <MessagesSquare size={18} />}
        eyebrow={readback ? 'Readback: check it understood' : 'The agent asks'}
        title={round.title || (readback ? 'Readback' : 'Interview round')}
        subtitle={
          readback
            ? 'These are the decisions the agent will design with. Choose to write the document, or change something first.'
            : 'The recommended answer is picked for you, with the agent’s reason. Change any you disagree with, or write your own.'
        }
      />
      <form onSubmit={submit} className="space-y-5">
        {round.questions.map((q) => {
          const p = picks[q.id] ?? { selected: [], other: '' };
          return (
            <fieldset key={q.id} className="min-w-0">
              <legend className="mb-2 flex flex-wrap items-center gap-2">
                <Badge tone="person">{q.header || q.id}</Badge>
                {expert && <span className="font-mono text-[12px] text-faint">{q.id}</span>}
                {q.multiSelect && <span className="text-[12px] text-muted">Pick any that apply</span>}
              </legend>
              <p className="mb-2 text-[14.5px] font-semibold text-ink">{q.question}</p>
              <div className="grid gap-2 md:grid-cols-2" role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={q.question}>
                {q.options.map((o) => {
                  const on = p.selected.includes(o.label);
                  return (
                    <button
                      key={o.label}
                      type="button"
                      role={q.multiSelect ? 'checkbox' : 'radio'}
                      aria-checked={on}
                      disabled={disabled}
                      onClick={() => setPicks((prev) => togglePick(prev, q.id, o.label, q.multiSelect))}
                      className={cn(
                        'flex gap-2.5 rounded-xl border p-3 text-left transition-colors disabled:opacity-60',
                        on ? 'border-accent bg-accent-soft' : 'border-line bg-surface hover:border-line-2',
                      )}
                    >
                      <span className={cn('mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center border', q.multiSelect ? 'rounded-md' : 'rounded-full', on ? 'border-accent bg-accent text-accent-ink' : 'border-line-2')}>
                        {on && <Check size={12} strokeWidth={3} />}
                      </span>
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-1.5 text-[13.5px] font-semibold text-ink">
                          {o.label.replace(/\s*\(recommended\)\s*$/i, '')}
                          {o.recommended && <Badge tone="good" icon={<Star size={11} />}>Recommended</Badge>}
                        </span>
                        {o.description && <span className="mt-0.5 block text-[12.5px] text-muted">{o.description}</span>}
                      </span>
                    </button>
                  );
                })}
              </div>
              <input
                className={cn(inputClass, 'mt-2')}
                value={p.other}
                maxLength={1000}
                disabled={disabled}
                onChange={(e) => setPicks((prev) => setOther(prev, q.id, e.target.value, q.multiSelect))}
                placeholder={q.multiSelect ? 'Anything else (optional)' : 'Or your own answer'}
                aria-label={`Your own answer: ${q.header || q.id}`}
              />
            </fieldset>
          );
        })}
        {problem && <p className="text-[13px] font-semibold text-bad-ink" role="alert">{problem}</p>}
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-4">
          <span className="text-[12.5px] text-muted">The agent’s next step can take a minute or two. This page updates on its own.</span>
          <Button type="submit" variant="primary" disabled={disabled || sending} icon={sending ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} data-testid="arch-send-answers">
            {sending ? 'Sending…' : readback ? 'Send my choice' : 'Send answers'}
          </Button>
        </div>
      </form>
    </Card>
  );
}
