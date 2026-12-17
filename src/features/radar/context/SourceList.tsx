import { Eye, FileText, NotebookPen, Pin, PinOff, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { loadSourceText, type ContextSource, type ContextTopic } from '../../../integrations/contextApi';
import { Badge } from '../../../ui/Badge';
import { Button } from '../../../ui/Button';
import { inputClass } from '../../../ui/Controls';
import { EmptyState } from '../../../ui/Layout';
import { Drawer, Modal } from '../../../ui/Modal';
import { cn } from '../../../ui/cn';
import { Stamp } from '../live/RunNote';
import { fmtBytes, fmtSize, TOPIC_INFO, TOPIC_LABEL } from './contextTopics';

interface SourceListProps {
  sources: readonly ContextSource[];
  busy: ReadonlySet<string>;
  setPinned: (s: ContextSource, pinned: boolean) => void;
  setTopic: (s: ContextSource, topic: ContextTopic) => void;
  remove: (s: ContextSource) => Promise<boolean>;
}

/** The text the agents read from one source, as kept on the server. */
function SourceDrawer({ source, onClose }: { source: ContextSource | null; onClose: () => void }) {
  const [view, setView] = useState<{ text: string; cut: boolean } | { error: string } | null>(null);
  const id = source?.id;
  useEffect(() => {
    if (!id) return undefined;
    let alive = true;
    setView(null);
    void loadSourceText(id).then((r) => alive && setView(r.ok ? { text: r.data.text, cut: r.data.cut } : { error: r.message }));
    return () => {
      alive = false;
    };
  }, [id]);
  return (
    <Drawer open={Boolean(source)} onClose={onClose} width={620} title={source?.title ?? ''} subtitle="The text agents read from it, as kept on FlightDeck’s server.">
      {!view && <p className="text-[13px] text-muted" role="status">Loading…</p>}
      {view && 'error' in view && <p className="text-[13px] text-warn-ink" role="alert">{view.error}</p>}
      {view && 'text' in view && (
        <div data-testid="context-source-text">
          <pre className="whitespace-pre-wrap break-words font-[inherit] text-[13px] leading-relaxed text-ink-2">{view.text}</pre>
          {view.cut && <p className="mt-2 text-[12.5px] text-muted">Showing the first part only. Agents can use all of it.</p>}
        </div>
      )}
    </Drawer>
  );
}

function SourceRow({ s, busy, setPinned, setTopic, onView, onDelete }: { s: ContextSource; busy: boolean; setPinned: SourceListProps['setPinned']; setTopic: SourceListProps['setTopic']; onView: () => void; onDelete: () => void }) {
  const facts = [
    s.kind === 'file' && s.fileType ? s.fileType.toUpperCase() : 'Note',
    s.sizeBytes !== undefined ? fmtBytes(s.sizeBytes) : null,
    fmtSize(s.textChars),
    s.by ? `added by ${s.by}` : null,
  ].filter(Boolean);
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3" data-testid="context-source">
      <span className="shrink-0 text-muted" aria-hidden="true">{s.kind === 'file' ? <FileText size={16} /> : <NotebookPen size={16} />}</span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 text-[14px] font-semibold text-ink">
          {s.title}
          {s.pinned && <Badge tone="accent" icon={<Pin size={11} />}>Every job</Badge>}
          {s.truncated && <Badge tone="warn" wrap>Very long: only the first part is kept</Badge>}
          {s.masked > 0 && <Badge wrap>{s.masked} personal detail(s) removed</Badge>}
        </p>
        <p className="mt-0.5 text-[12px] text-muted">
          {facts.join(' · ')} · <Stamp at={s.updatedAt} />
        </p>
      </div>
      <select className={cn(inputClass, 'w-auto py-1 text-[12.5px]')} value={s.topic} disabled={busy} aria-label={`Topic of ${s.title}`} onChange={(e) => setTopic(s, e.target.value as ContextTopic)}>
        {TOPIC_INFO.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
      </select>
      <div className="flex gap-1">
        <Button size="sm" variant="ghost" icon={<Eye size={14} />} onClick={onView}>View</Button>
        <Button size="sm" variant="ghost" icon={s.pinned ? <PinOff size={14} /> : <Pin size={14} />} disabled={busy} onClick={() => setPinned(s, !s.pinned)}>
          {s.pinned ? 'Unpin' : 'Pin'}
        </Button>
        <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} disabled={busy} onClick={onDelete} aria-label={`Delete ${s.title}`}>Delete</Button>
      </div>
    </li>
  );
}

/** Everything the experts have added, pinned first, grouped by topic. */
export function SourceList({ sources, busy, setPinned, setTopic, remove }: SourceListProps) {
  const [viewing, setViewing] = useState<ContextSource | null>(null);
  const [deleting, setDeleting] = useState<ContextSource | null>(null);
  if (sources.length === 0) {
    return <EmptyState title="Nothing added yet" body="Start with a note on what TLE is, then drop in the documents you already have: decks, playbooks, rate cards, process notes." />;
  }
  const groups = TOPIC_INFO.map((t) => ({ t, list: sources.filter((s) => s.topic === t.id) })).filter((g) => g.list.length);
  return (
    <div className="space-y-4">
      {groups.map(({ t, list }) => (
        <section key={t.id}>
          <h3 className="mb-1.5 text-[12px] font-bold tracking-[0.08em] text-muted uppercase">{TOPIC_LABEL[t.id]} · {list.length}</h3>
          <ul className="divide-y divide-line/60 rounded-2xl border border-line bg-surface">
            {list.map((s) => (
              <SourceRow key={s.id} s={s} busy={busy.has(s.id)} setPinned={setPinned} setTopic={setTopic} onView={() => setViewing(s)} onDelete={() => setDeleting(s)} />
            ))}
          </ul>
        </section>
      ))}
      <SourceDrawer source={viewing} onClose={() => setViewing(null)} />
      {deleting && (
        <Modal open onClose={() => setDeleting(null)} size="sm" icon={<Trash2 size={18} className="text-bad-ink" />} title={`Delete “${deleting.title}”?`} subtitle="Agents stop getting it from their next job.">
          <div className="flex justify-end gap-2" data-testid="context-delete">
            <Button variant="ghost" onClick={() => setDeleting(null)}>Keep it</Button>
            <Button
              variant="danger"
              icon={<Trash2 size={15} />}
              onClick={() => {
                const s = deleting;
                void remove(s).then((gone) => gone && setDeleting(null));
              }}
            >
              Delete
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
