import { NotebookPen, Pin } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { ContextTopic, NoteInput } from '../../../integrations/contextApi';
import { Button } from '../../../ui/Button';
import { Field, inputClass } from '../../../ui/Controls';
import { Modal } from '../../../ui/Modal';
import { cn } from '../../../ui/cn';
import { TOPIC_INFO } from './contextTopics';

export interface NoteStart {
  topic: ContextTopic;
  /** A guiding question, used as the title. */
  title?: string;
}

interface NoteModalProps {
  start: NoteStart | null;
  onClose: () => void;
  onSave: (input: NoteInput) => Promise<boolean>;
}

const MAX_NOTE = 300_000;

/** Write or paste anything: a few lines, or a whole document. Its topic helps agents find it. */
export function NoteModal({ start, onClose, onSave }: NoteModalProps) {
  const [title, setTitle] = useState('');
  const [topic, setTopic] = useState<ContextTopic>('business');
  const [text, setText] = useState('');
  const [pinned, setPinned] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!start) return;
    setTitle(start.title ?? '');
    setTopic(start.topic);
    setText('');
    setPinned(start.topic === 'business' || start.topic === 'goals');
    setProblem(null);
  }, [start]);

  if (!start) return null;
  const info = TOPIC_INFO.find((t) => t.id === topic);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return setProblem('Give it a title, eg the question it answers.');
    if (!text.trim()) return setProblem('Write or paste the answer.');
    setSaving(true);
    const saved = await onSave({ title: title.trim(), topic, text, pinned });
    setSaving(false);
    if (saved) onClose();
    return undefined;
  };

  return (
    <Modal open onClose={onClose} size="lg" icon={<NotebookPen size={18} className="text-accent" />} title="Teach the agents" subtitle="Write it the way you would explain it to a new colleague. Paste as much as you like.">
      <form onSubmit={(e) => void submit(e)} className="space-y-3" data-testid="context-note-form">
        <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
          <Field label="Title">
            <input className={inputClass} value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} placeholder="eg How an enquiry becomes an enrolment" />
          </Field>
          <Field label="About">
            <select className={inputClass} value={topic} onChange={(e) => setTopic(e.target.value as ContextTopic)}>
              {TOPIC_INFO.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select>
          </Field>
        </div>
        {info && info.questions.length > 0 && (
          <p className="text-[12.5px] text-muted">
            Ideas: {info.questions.join(' · ')}
          </p>
        )}
        <Field label="What should the agents know?" hint={`${text.length.toLocaleString('en-IN')} characters. Emails, phone numbers, Aadhaar and PAN are removed automatically.`}>
          <textarea className={cn(inputClass, 'min-h-[220px] font-[inherit]')} value={text} maxLength={MAX_NOTE} onChange={(e) => setText(e.target.value)} />
        </Field>
        <label className="flex items-center gap-1.5 text-[13px] text-ink-2">
          <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
          <Pin size={13} aria-hidden="true" /> Give this to every agent job (best for the basics, like what TLE is and this year’s goals)
        </label>
        {problem && <p className="text-[13px] font-semibold text-bad-ink" role="alert">{problem}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
        </div>
      </form>
    </Modal>
  );
}
