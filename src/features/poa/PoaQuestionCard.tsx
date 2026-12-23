import { CheckCircle2, Circle, CircleDot, Lock, MessageCircleQuestion, Sparkles } from 'lucide-react';
import { useState } from 'react';
import type { PoaQuestion } from '../../integrations/poaApi';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { inputClass } from '../../ui/Controls';
import { cn } from '../../ui/cn';
import { decisionLabel, decisionVariant, kindLabel, needsWords } from './poaWords';

export interface QuestionActions {
  answer: (q: PoaQuestion, choices: string[], text: string) => Promise<boolean>;
  decide: (q: PoaQuestion, decision: string, note: string) => Promise<boolean>;
}

/** What POA's plan, design or check says, in a few lines, so the person decides knowing what they approve. */
function ContextLines({ context, skip = [] }: { context: Record<string, unknown>; skip?: string[] }) {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(context)) {
    if (k === 'trimmed' || skip.includes(k)) continue;
    if (Array.isArray(v) && v.length > 0) {
      const items = v.slice(0, 8).map((x) => (typeof x === 'string' ? x : typeof x === 'object' && x !== null ? String((x as Record<string, unknown>).title ?? (x as Record<string, unknown>).name ?? (x as Record<string, unknown>).key ?? JSON.stringify(x)) : String(x)));
      lines.push(`${k.replace(/_/g, ' ')}: ${items.join(' · ')}${v.length > 8 ? ` (+${v.length - 8})` : ''}`);
    } else if (typeof v === 'string' && v.trim()) lines.push(`${k.replace(/_/g, ' ')}: ${v.length > 240 ? `${v.slice(0, 240)}…` : v}`);
    else if (typeof v === 'number' || typeof v === 'boolean') lines.push(`${k.replace(/_/g, ' ')}: ${String(v)}`);
  }
  if (lines.length === 0) return null;
  return (
    <ul className="mt-3 space-y-1 text-[12.5px] leading-snug text-[var(--muted)]">
      {lines.slice(0, 8).map((l) => <li key={l} className="break-words">{l}</li>)}
    </ul>
  );
}

const PLAN_KEYS = ['solution', 'tasks', 'issues', 'approval_reasons'];
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** The plan a product owner or tech lead approves: what it builds, its tasks, and why POA flags it. */
export function PlanContext({ context }: { context: Record<string, unknown> }) {
  const tasks = (Array.isArray(context.tasks) ? context.tasks : [])
    .map((t): Record<string, unknown> | null => (typeof t === 'string' ? { title: t } : typeof t === 'object' && t !== null ? (t as Record<string, unknown>) : null))
    .filter((t): t is Record<string, unknown> => t !== null);
  const issues = strings(context.issues);
  const reasons = strings(context.approval_reasons);
  const solution = typeof context.solution === 'string' ? context.solution : '';
  return (
    <div className="mt-3 space-y-3 text-[12.5px]">
      {solution && <p className="leading-snug text-[var(--muted)]">{solution}</p>}
      {tasks.length > 0 && (
        <div>
          <p className="font-semibold">{tasks.length} tasks</p>
          <ol className="mt-1 divide-y divide-[var(--line)] rounded-xl border border-[var(--line)]">
            {tasks.map((t, i) => {
              const deps = strings(t.depends_on);
              return (
                <li key={String(t.key ?? i)} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
                  <span className="w-12 font-mono text-[11px] text-[var(--muted)]">{String(t.key ?? '')}</span>
                  <span className="min-w-0 flex-1">{String(t.title ?? '')}</span>
                  {typeof t.type === 'string' && <span className="text-[11px] text-[var(--muted)]">{t.type.replace(/_/g, ' ').toLowerCase()}</span>}
                  {typeof t.risk === 'string' && <Badge tone={t.risk === 'HIGH' ? 'bad' : t.risk === 'MEDIUM' ? 'warn' : 'neutral'}>{t.risk.toLowerCase()} risk</Badge>}
                  {deps.length > 0 && <span className="text-[11px] text-[var(--muted)]">after {deps.join(', ')}</span>}
                </li>
              );
            })}
          </ol>
        </div>
      )}
      {issues.length > 0 && (
        <details className="rounded-xl border border-[var(--line)] px-3 py-2">
          <summary className="cursor-pointer font-semibold text-[var(--bad,#dc2626)]">POA’s checks found {issues.length} issue{issues.length === 1 ? '' : 's'}</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[var(--muted)]">{issues.map((x) => <li key={x}>{x}</li>)}</ul>
        </details>
      )}
      {reasons.length > 0 && (
        <details className="rounded-xl border border-[var(--line)] px-3 py-2">
          <summary className="cursor-pointer font-semibold">Why it needs a person’s approval ({reasons.length})</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[var(--muted)]">{reasons.map((x) => <li key={x}>{x}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

export interface Mockup {
  id: string;
  screen: string;
  url: string;
}

/** The screens the Visualization Agent drew for a UI review; only POA's own signed https links are shown. */
export function mockupsOf(q: PoaQuestion): { version: number; notes: string; images: Mockup[] } | null {
  if (q.kind !== 'ui_review') return null;
  const c = q.context;
  const images = (Array.isArray(c.images) ? c.images : []).flatMap((x): Mockup[] => {
    if (typeof x !== 'object' || x === null) return [];
    const o = x as Record<string, unknown>;
    const url = typeof o.url === 'string' && /^https:\/\/[^/@]+\/v1\/mockups\//.test(o.url) ? o.url : '';
    return [{ id: String(o.id ?? ''), screen: String(o.screen || o.file || 'Screen'), url }];
  });
  return { version: typeof c.version === 'number' ? c.version : 1, notes: typeof c.notes === 'string' ? c.notes : '', images };
}

function Mockups({ q }: { q: PoaQuestion }) {
  const m = mockupsOf(q);
  if (!m) return null;
  return (
    <div className="mt-3 space-y-2" data-testid="ui-mockups">
      <p className="text-[12.5px] text-[var(--muted)]">
        Version {m.version} · {m.images.length} screen{m.images.length === 1 ? '' : 's'}. Open one to see it full size.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {m.images.map((i) => (
          <figure key={i.id} className="overflow-hidden rounded-xl border border-[var(--line)]">
            {i.url ? (
              <a href={i.url} target="_blank" rel="noopener noreferrer">
                <img src={i.url} alt={`Mockup: ${i.screen}`} loading="lazy" referrerPolicy="no-referrer" className="block max-h-72 w-full bg-[var(--surface-2)] object-contain" />
              </a>
            ) : (
              <div className="flex h-32 items-center justify-center bg-[var(--surface-2)] text-[12px] text-[var(--muted)]">Image not available</div>
            )}
            <figcaption className="border-t border-[var(--line)] px-3 py-1.5 text-[12.5px] font-medium">{i.screen}</figcaption>
          </figure>
        ))}
      </div>
      {m.notes && <p className="text-[12.5px] leading-snug text-[var(--muted)]">{m.notes}</p>}
    </div>
  );
}

export interface ClarifyItem {
  id: string;
  question: string;
  detail: string;
  impact: string;
  blocking: boolean;
}

/** A clarification gate's own questions (POA asks them per item id), so each gets its own answer. */
export function clarifyItems(q: PoaQuestion): ClarifyItem[] {
  if (q.kind !== 'clarification' || !Array.isArray(q.context.items)) return [];
  const blocking = Array.isArray(q.context.blocking_reasons) ? q.context.blocking_reasons.map(String) : [];
  return q.context.items.flatMap((x) => {
    if (typeof x !== 'object' || x === null) return [];
    const o = x as Record<string, unknown>;
    const id = typeof o.id === 'string' ? o.id : '';
    const question = typeof o.question === 'string' ? o.question : '';
    if (!id || !question) return [];
    return [{ id, question, detail: typeof o.detail === 'string' ? o.detail : '', impact: typeof o.impact === 'string' ? o.impact : '', blocking: blocking.some((b) => b.startsWith(`${id}:`)) }];
  });
}

/** What POA reads for "answer": one line per answered item, `ID: answer`, then any general note. */
export function clarifyText(items: ClarifyItem[], answers: Record<string, string>, note: string): string {
  return [...items.filter((i) => answers[i.id]?.trim()).map((i) => `${i.id}: ${answers[i.id]!.trim()}`), note.trim()].filter(Boolean).join('\n');
}

/**
 * What starts ticked. In "what to build now" (scope) everything the person asked for starts ticked and POA's own
 * suggestions (extras it thinks a complete product needs) start unticked: the person opts in to those. Other
 * questions start empty ("which existing features should still change" is opt-in too).
 */
export const startPicked = (q: PoaQuestion): string[] => (q.multi && q.kind === 'scope' ? q.options.filter((o) => !o.suggested).map((o) => o.id) : []);

export function PoaQuestionCard({ q, busy, actions }: { q: PoaQuestion; busy: boolean; actions: QuestionActions }) {
  const [picked, setPicked] = useState<string[]>(() => startPicked(q));
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState('');
  const [itemAnswers, setItemAnswers] = useState<Record<string, string>>({});
  const locked = !q.canAnswer;
  const items = clarifyItems(q);

  const toggle = (optionId: string) =>
    setPicked((cur) => (q.multi ? (cur.includes(optionId) ? cur.filter((x) => x !== optionId) : [...cur, optionId]) : [optionId]));

  const sendAnswer = async () => {
    if (picked.length === 0 && !text.trim()) return setProblem(q.allowText ? 'Pick an option or write an answer.' : 'Pick an option.');
    if (q.kind === 'ui_review' && picked.includes('changes') && !text.trim()) return setProblem('Say what should change in the screens: the agent draws them again from your words.');
    setProblem('');
    if (await actions.answer(q, picked, text.trim())) setText('');
  };

  const sendDecision = async (d: string) => {
    const words = d === 'answer' && items.length > 0 ? clarifyText(items, itemAnswers, note) : note.trim();
    if (needsWords(d) && !words) return setProblem(d === 'answer' ? 'Write your answers first.' : 'Say what should change: FlightDeck works from your words.');
    setProblem('');
    if (await actions.decide(q, d, words)) {
      setNote('');
      setItemAnswers({});
    }
  };

  return (
    <Card className="border-l-4" style={{ borderLeftColor: locked ? 'var(--line)' : 'var(--accent)' }}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={locked ? 'neutral' : 'person'} icon={<MessageCircleQuestion size={12} />}>{kindLabel(q.kind)}</Badge>
        <span className="text-[12px] text-[var(--muted)]">{q.who} decides</span>
        <span className="ml-auto font-mono text-[11px] text-[var(--muted)]">{q.id}</span>
      </div>
      <p className="mt-2 text-[15px] font-semibold leading-snug">{q.prompt}</p>
      {q.source === 'gate' && q.kind === 'plan_approval' && <PlanContext context={q.context} />}
      <Mockups q={q} />
      {q.source === 'gate' && (
        <ContextLines context={q.context} skip={items.length > 0 ? ['items', 'blocking_reasons', 'handled_by_poa'] : q.kind === 'plan_approval' ? PLAN_KEYS : []} />
      )}
      {items.length > 0 && (
        <ol className="mt-3 space-y-3">
          {items.map((i) => (
            <li key={i.id} className="rounded-xl border border-[var(--line)] px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[11px] text-[var(--muted)]">{i.id}</span>
                {i.impact && <Badge tone={i.impact === 'HIGH' ? 'bad' : 'neutral'}>{i.impact.toLowerCase()} impact</Badge>}
                {i.blocking && <Badge tone="person">Blocks planning</Badge>}
              </div>
              <label htmlFor={`clarify-${q.id}-${i.id}`} className="mt-1 block text-[13.5px] font-medium leading-snug">{i.question}</label>
              {i.detail && <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">{i.detail}</p>}
              {!locked && (
                <textarea
                  id={`clarify-${q.id}-${i.id}`}
                  className={cn(inputClass, 'mt-2 min-h-[52px]')}
                  placeholder="Your answer (leave empty and FlightDeck assumes)"
                  value={itemAnswers[i.id] ?? ''}
                  disabled={busy}
                  maxLength={1500}
                  onChange={(e) => setItemAnswers((cur) => ({ ...cur, [i.id]: e.target.value }))}
                />
              )}
            </li>
          ))}
        </ol>
      )}

      {q.source === 'team' && q.options.length > 0 && (
        <div className="mt-3 grid gap-2" role={q.multi ? 'group' : 'radiogroup'} aria-label={q.prompt}>
          {q.options.map((o) => {
            const on = picked.includes(o.id);
            return (
              <button
                key={o.id}
                type="button"
                role={q.multi ? 'checkbox' : 'radio'}
                aria-checked={on}
                disabled={locked || busy}
                onClick={() => toggle(o.id)}
                className={cn(
                  'flex w-full items-start gap-3 rounded-xl border px-3 py-2.5 text-left transition',
                  on ? 'border-[var(--accent)] bg-[var(--accent-soft,rgba(37,99,235,0.06))]' : 'border-[var(--line)] hover:border-[var(--accent)]',
                  (locked || busy) && 'cursor-not-allowed opacity-70',
                )}
              >
                <span className="mt-0.5 text-[var(--accent)]">{on ? (q.multi ? <CheckCircle2 size={16} /> : <CircleDot size={16} />) : <Circle size={16} />}</span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-[13.5px] font-medium">
                    {o.label}
                    {o.label !== o.id && <span className="font-mono text-[11px] text-[var(--muted)]">{o.id}</span>}
                    {o.suggested && <Badge tone="memory" icon={<Sparkles size={11} />}>Suggested</Badge>}
                  </span>
                  {o.detail && <span className="mt-0.5 block text-[12.5px] text-[var(--muted)]">{o.detail}</span>}
                </span>
              </button>
            );
          })}
          {q.multi && !locked && (
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPicked(q.options.map((o) => o.id))}>Select all</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPicked([])}>Clear</Button>
            </div>
          )}
        </div>
      )}

      {locked ? (
        <p className="mt-3 flex items-center gap-2 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-[12.5px] text-[var(--muted)]">
          <Lock size={13} /> Your seat can follow this, not decide it. {q.who} decides.
        </p>
      ) : q.source === 'team' ? (
        <div className="mt-3 space-y-2">
          {q.allowText && (
            <textarea
              className={cn(inputClass, 'min-h-[64px]')}
              placeholder={q.options.length ? 'Or say it in your words (optional)' : 'Your answer'}
              value={text}
              disabled={busy}
              onChange={(e) => setText(e.target.value)}
              maxLength={4000}
            />
          )}
          <div className="flex items-center gap-3">
            <Button variant="primary" disabled={busy} onClick={() => void sendAnswer()}>{busy ? 'Sending to FlightDeck…' : 'Send answer'}</Button>
            {q.multi && <span className="text-[12px] text-[var(--muted)]">{picked.length} of {q.options.length} picked</span>}
          </div>
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          <textarea
            className={cn(inputClass, 'min-h-[64px]')}
            placeholder={items.length > 0 ? 'Anything else FlightDeck should know (optional)' : q.options.some((o) => needsWords(o.id)) ? 'Your words: a note on an approval, or what should change (needed to reject)' : 'A note (optional)'}
            value={note}
            disabled={busy}
            onChange={(e) => setNote(e.target.value)}
            maxLength={4000}
          />
          <div className="flex flex-wrap gap-2">
            {q.options.map((o) => (
              <Button key={o.id} variant={decisionVariant(o.id)} disabled={busy} onClick={() => void sendDecision(o.id)}>
                {busy ? 'Sending…' : decisionLabel(o.id)}
              </Button>
            ))}
          </div>
        </div>
      )}
      {problem && <p className="mt-2 text-[12.5px] text-[var(--bad,#dc2626)]" role="alert">{problem}</p>}
    </Card>
  );
}
