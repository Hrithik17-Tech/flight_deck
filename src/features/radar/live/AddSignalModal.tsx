import { Newspaper } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { WATCH_IDS, WATCHES, type SignalTone } from '../../../domain/market';
import type { LiveIdea, NewSignalInput } from '../../../integrations/radarApi';
import { Button } from '../../../ui/Button';
import { Field, inputClass } from '../../../ui/Controls';
import { Modal } from '../../../ui/Modal';
import { cn } from '../../../ui/cn';
import { istToday } from './liveRadar';
import { emptySignal, readSignal, type SignalFields } from './liveForms';

interface AddSignalModalProps {
  open: boolean;
  ideas: readonly LiveIdea[];
  onClose: () => void;
  onAdd: (input: NewSignalInput) => Promise<boolean>;
}

const TONES: readonly { id: SignalTone; label: string }[] = [
  { id: 'opportunity', label: 'Opportunity' },
  { id: 'threat', label: 'Threat' },
  { id: 'watch', label: 'Worth knowing' },
];

/** A person adds a public news item the Market Scout should read. Public sources only, with the link. */
export function AddSignalModal({ open, ideas, onClose, onAdd }: AddSignalModalProps) {
  const [f, setF] = useState<SignalFields>(() => emptySignal(istToday(Date.now())));
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof SignalFields>(k: K, v: SignalFields[K]) => setF((prev) => ({ ...prev, [k]: v }));

  const close = () => {
    setF(emptySignal(istToday(Date.now())));
    setProblem(null);
    onClose();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const read = readSignal(f);
    if (!read.ok) {
      setProblem(read.problem);
      return;
    }
    setSaving(true);
    const added = await onAdd(read.value);
    setSaving(false);
    if (added) close();
  };

  return (
    <Modal open={open} onClose={close} size="lg" icon={<Newspaper size={18} className="text-accent" />} title="Add an outside signal" subtitle="Public news only, following the site’s terms. A person checks it before anything is scored.">
      <form onSubmit={submit} className="space-y-3" data-testid="add-signal-form">
        <Field label="Headline">
          <input className={inputClass} value={f.headline} maxLength={200} onChange={(e) => set('headline', e.target.value)} />
        </Field>
        <Field label="What it means for TLE">
          <textarea className={cn(inputClass, 'min-h-[64px]')} value={f.means} maxLength={400} onChange={(e) => set('means', e.target.value)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Source">
            <input className={inputClass} value={f.sourceName} maxLength={80} onChange={(e) => set('sourceName', e.target.value)} placeholder="eg UGC" />
          </Field>
          <Field label="Link (https)">
            <input className={inputClass} type="url" value={f.sourceUrl} maxLength={500} onChange={(e) => set('sourceUrl', e.target.value)} placeholder="https://" />
          </Field>
          <Field label="Published on">
            <input className={inputClass} type="date" value={f.publishedOn} onChange={(e) => set('publishedOn', e.target.value)} />
          </Field>
          <Field label="Watch">
            <select className={inputClass} value={f.watch} onChange={(e) => set('watch', e.target.value)}>
              {WATCH_IDS.map((w) => <option key={w} value={w}>{w} · {WATCHES[w].name}</option>)}
            </select>
          </Field>
          <Field label="Kind of signal">
            <select className={inputClass} value={f.tone} onChange={(e) => set('tone', e.target.value as SignalTone)}>
              {TONES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select>
          </Field>
          <Field label="Feeds a card (optional)">
            <select className={inputClass} value={f.ideaId} onChange={(e) => set('ideaId', e.target.value)}>
              <option value="">Not an idea yet</option>
              {ideas.map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}
            </select>
          </Field>
        </div>
        {problem && <p className="text-[13px] font-semibold text-bad-ink" role="alert">{problem}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={saving}>{saving ? 'Adding…' : 'Add the signal'}</Button>
        </div>
      </form>
    </Modal>
  );
}
