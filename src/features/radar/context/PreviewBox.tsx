import { Loader2, Search } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { previewContext, type ContextPreview } from '../../../integrations/contextApi';
import { Button } from '../../../ui/Button';
import { inputClass } from '../../../ui/Controls';
import { cn } from '../../../ui/cn';

/**
 * "What would an agent be told?" Type a card's title (or any idea) and see the exact business context
 * Flight Control would hand the agent: the pinned basics, then the best matches.
 */
export function PreviewBox() {
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ContextPreview | { error: string } | null>(null);

  const ask = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const r = await previewContext(q);
    setBusy(false);
    setResult(r.ok ? r.data : { error: r.message });
  };

  return (
    <div className="space-y-3" data-testid="context-preview">
      <form onSubmit={(e) => void ask(e)} className="flex flex-wrap gap-2">
        <input className={cn(inputClass, 'min-w-0 flex-1')} value={q} maxLength={500} onChange={(e) => setQ(e.target.value)} placeholder="eg Same-day employer desk" aria-label="A card or idea" />
        <Button type="submit" variant="primary" icon={busy ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />} disabled={busy}>
          See what an agent gets
        </Button>
      </form>
      {result && 'error' in result && <p className="text-[13px] text-warn-ink" role="alert">{result.error}</p>}
      {result && 'chars' in result && (
        result.text ? (
          <div className="rounded-2xl border border-line bg-surface-2 p-3" data-testid="context-preview-result">
            <p className="text-[12.5px] text-muted">
              From {result.sources.length} {result.sources.length === 1 ? 'source' : 'sources'}: {result.sources.map((s) => s.title).join(', ')}.
            </p>
            <pre className="mt-2 whitespace-pre-wrap break-words font-[inherit] text-[13px] leading-relaxed text-ink-2">{result.text}</pre>
          </div>
        ) : (
          <p className="text-[13px] text-muted" data-testid="context-preview-result">Nothing matches yet. Pin the basics, or add notes and files that use these words.</p>
        )
      )}
    </div>
  );
}
