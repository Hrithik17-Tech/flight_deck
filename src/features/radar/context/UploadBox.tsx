import { FileUp, Loader2, Pin, UploadCloud, X } from 'lucide-react';
import { useRef, useState, type DragEvent } from 'react';
import type { ContextTopic, ContextView, UploadResult } from '../../../integrations/contextApi';
import { Button } from '../../../ui/Button';
import { inputClass } from '../../../ui/Controls';
import { cn } from '../../../ui/cn';
import { ACCEPT, fmtBytes, TOPIC_INFO } from './contextTopics';

interface UploadBoxProps {
  limits: ContextView['limits'];
  uploading: boolean;
  upload: (files: readonly File[], topic: ContextTopic, pinned: boolean) => Promise<UploadResult | null>;
}

const typeOf = (name: string): string => (name.match(/\.([a-z0-9]+)$/i)?.[1] ?? '').toLowerCase();

/** Drop files (or choose them), say what they are about, send. Shows which files could not be read, and why. */
export function UploadBox({ limits, uploading, upload }: UploadBoxProps) {
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [topic, setTopic] = useState<ContextTopic>('business');
  const [pinned, setPinned] = useState(false);
  const [over, setOver] = useState(false);
  const [result, setResult] = useState<UploadResult | null>(null);
  const maxBytes = limits.maxFileMb * 1024 * 1024;

  const take = (list: FileList | null) => {
    if (!list) return;
    setResult(null);
    setFiles((prev) => {
      const names = new Set(prev.map((f) => f.name));
      return [...prev, ...[...list].filter((f) => !names.has(f.name))].slice(0, limits.maxFiles);
    });
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    take(e.dataTransfer.files);
  };
  const send = async () => {
    // Only the files it can read: the rest stay listed, marked, for the person to remove.
    const r = await upload(files.filter((f) => !warn(f)), topic, pinned);
    if (r) {
      setResult(r);
      setFiles([]);
      if (input.current) input.current.value = '';
    }
  };
  const warn = (f: File): string | null => {
    if (!limits.types.includes(typeOf(f.name) === 'htm' ? 'html' : typeOf(f.name) === 'markdown' ? 'md' : typeOf(f.name))) return 'can’t be read';
    return f.size > maxBytes ? `over ${limits.maxFileMb} MB` : null;
  };
  const ready = files.filter((f) => !warn(f));

  return (
    <div className="space-y-3" data-testid="context-upload">
      <div
        role="button"
        tabIndex={0}
        onClick={() => input.current?.click()}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={cn(
          'flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-4 py-8 text-center transition-colors',
          over ? 'border-accent bg-accent-soft' : 'border-line-2 bg-surface-2 hover:border-accent',
        )}
      >
        <UploadCloud size={28} className="text-accent" aria-hidden="true" />
        <p className="mt-2 text-[15px] font-semibold text-ink">Drop files here, or click to choose</p>
        <p className="mt-1 text-[12.5px] text-muted">
          PDF, Word, PowerPoint, Excel, CSV, text, Markdown, JSON or HTML · up to {limits.maxFiles} at a time, {limits.maxFileMb} MB each. Only the text is kept.
        </p>
        <input ref={input} type="file" multiple accept={ACCEPT} className="hidden" data-testid="context-file-input" onChange={(e) => take(e.target.files)} />
      </div>

      {files.length > 0 && (
        <div className="rounded-2xl border border-line bg-surface p-3">
          <ul className="space-y-1">
            {files.map((f) => (
              <li key={f.name} className="flex items-center gap-2 text-[13px]">
                <FileUp size={14} className="shrink-0 text-muted" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-ink">{f.name}</span>
                <span className="text-[12px] text-faint">{fmtBytes(f.size)}</span>
                {warn(f) && <span className="text-[12px] font-semibold text-bad-ink">{warn(f)}</span>}
                <button type="button" className="rounded p-0.5 text-muted hover:text-ink" aria-label={`Remove ${f.name}`} onClick={() => setFiles((prev) => prev.filter((x) => x !== f))}>
                  <X size={14} />
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-[13px] text-ink-2">
              About
              <select className={cn(inputClass, 'w-auto py-1.5')} value={topic} onChange={(e) => setTopic(e.target.value as ContextTopic)} data-testid="context-upload-topic">
                {TOPIC_INFO.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-1.5 text-[13px] text-ink-2">
              <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
              <Pin size={13} aria-hidden="true" /> Give to every agent job
            </label>
            <Button variant="primary" size="sm" className="ml-auto" icon={uploading ? <Loader2 size={14} className="animate-spin" /> : <UploadCloud size={14} />} disabled={uploading || ready.length === 0} onClick={() => void send()}>
              {uploading ? 'Reading the files…' : `Add ${ready.length} ${ready.length === 1 ? 'file' : 'files'}`}
            </Button>
          </div>
        </div>
      )}

      {result && result.failed.length > 0 && (
        <div className="rounded-xl bg-[color-mix(in_srgb,var(--warn)_12%,transparent)] px-3 py-2 text-[13px] text-warn-ink" role="alert" data-testid="context-upload-failed">
          {result.failed.map((f) => (
            <p key={f.fileName}>
              <span className="font-semibold">{f.fileName}:</span> {f.reason}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
