import { Lightbulb } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { WATCH_IDS, WATCHES } from '../../../domain/market';
import type { OpportunityKind, ScoutId } from '../../../domain/opportunity';
import type { LiveIdea, NewIdeaInput } from '../../../integrations/radarApi';
import { Button } from '../../../ui/Button';
import { Field, inputClass } from '../../../ui/Controls';
import { Modal } from '../../../ui/Modal';
import { cn } from '../../../ui/cn';
import { KIND_LABEL } from '../wording';
import { EMPTY_IDEA, readIdea, type IdeaFields } from './liveForms';

interface NewIdeaModalProps {
  open: boolean;
  onClose: () => void;
  onCreate: (input: NewIdeaInput) => Promise<LiveIdea | null>;
}

const SCOUT_LABEL: Readonly<Record<ScoutId, string>> = { inside: 'Inside TLE (TDRF, JIRA, Mochi)', product: 'One of our apps', market: 'The market outside' };
const KINDS: readonly OpportunityKind[] = ['leak', 'gap', 'bet', 'threat'];

/** Add a card by hand. It starts spotted, with no numbers: Fit & Size suggests them, a person sets them. */
export function NewIdeaModal({ open, onClose, onCreate }: NewIdeaModalProps) {
  const [f, setF] = useState<IdeaFields>(EMPTY_IDEA);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof IdeaFields>(k: K, v: IdeaFields[K]) => setF((prev) => ({ ...prev, [k]: v }));
  const toggleWatch = (w: string) => set('watches', f.watches.includes(w) ? f.watches.filter((x) => x !== w) : [...f.watches, w]);

  const close = () => {
    setF(EMPTY_IDEA);
    setProblem(null);
    onClose();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const read = readIdea(f);
    if (!read.ok) {
      setProblem(read.problem);
      return;
    }
    setSaving(true);
    const made = await onCreate(read.value);
    setSaving(false);
    if (made) close();
  };

  return (
    <Modal open={open} onClose={close} size="lg" icon={<Lightbulb size={18} className="text-accent" />} title="New idea card" subtitle="It starts as spotted. No names, phone numbers or emails: cards go to the agents.">
      <form onSubmit={submit} className="space-y-3" data-testid="new-idea-form">
        <Field label="Title">
          <input className={inputClass} value={f.title} maxLength={120} onChange={(e) => set('title', e.target.value)} placeholder="eg Alumni mentors for employers" />
        </Field>
        <Field label="In one plain sentence" hint="What it is and who it helps. Agents read this.">
          <textarea className={cn(inputClass, 'min-h-[72px]')} value={f.plain} maxLength={400} onChange={(e) => set('plain', e.target.value)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Kind">
            <select className={inputClass} value={f.kind} onChange={(e) => set('kind', e.target.value as OpportunityKind)}>
              {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </select>
          </Field>
          <Field label="Found in">
            <select className={inputClass} value={f.scout} onChange={(e) => set('scout', e.target.value as ScoutId)}>
              {(Object.keys(SCOUT_LABEL) as ScoutId[]).map((s) => <option key={s} value={s}>{SCOUT_LABEL[s]}</option>)}
            </select>
          </Field>
          <Field label="Where exactly (optional)" hint="eg Alumni app, TDRF, a UGC notice">
            <input className={inputClass} value={f.source} maxLength={60} onChange={(e) => set('source', e.target.value)} />
          </Field>
          <Field label="Outside window closes (optional)">
            <input className={inputClass} type="date" value={f.windowCloses} onChange={(e) => set('windowCloses', e.target.value)} />
          </Field>
          <Field label="Waits for an outside yes (optional)" hint="Kept off the board until then">
            <input className={inputClass} value={f.needsOutsideDecision} maxLength={120} onChange={(e) => set('needsOutsideDecision', e.target.value)} />
          </Field>
          <Field label="Money with no rate-card line (optional)" hint="Shown, never counted">
            <input className={inputClass} value={f.needsFinanceLine} maxLength={120} onChange={(e) => set('needsFinanceLine', e.target.value)} />
          </Field>
        </div>
        {f.scout === 'market' && (
          <fieldset>
            <legend className="mb-1 text-[13px] font-semibold text-ink-2">Outside watches that found it</legend>
            <div className="flex flex-wrap gap-1.5">
              {WATCH_IDS.map((w) => (
                <button
                  key={w}
                  type="button"
                  aria-pressed={f.watches.includes(w)}
                  onClick={() => toggleWatch(w)}
                  className={cn('rounded-full border px-2.5 py-1 text-[12px] font-semibold', f.watches.includes(w) ? 'border-accent bg-accent-soft text-ink' : 'border-line text-muted')}
                >
                  {w} · {WATCHES[w].name}
                </button>
              ))}
            </div>
          </fieldset>
        )}
        {problem && <p className="text-[13px] font-semibold text-bad-ink" role="alert">{problem}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={saving}>{saving ? 'Adding…' : 'Add the card'}</Button>
        </div>
      </form>
    </Modal>
  );
}
