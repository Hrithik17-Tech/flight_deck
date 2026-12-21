import { useMemo, type ReactNode } from 'react';
import { parseInline, parseMarkdown, type MdBlock } from '../../domain/markdown';
import { cn } from '../../ui/cn';
import { CodeBlock } from '../../ui/Layout';

/** Inline text: bold, italic, code and https links. Plain React text, never HTML. */
export function Inline({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((p, i) => {
        switch (p.kind) {
          case 'strong':
            return <strong key={i} className="font-semibold text-ink">{p.text}</strong>;
          case 'em':
            return <em key={i}>{p.text}</em>;
          case 'code':
            return <code key={i} className="rounded bg-surface-3 px-1 py-0.5 font-mono text-[0.9em] text-ink">{p.text}</code>;
          case 'link':
            return <a key={i} href={p.href} target="_blank" rel="noopener noreferrer" className="font-semibold text-accent underline-offset-2 hover:underline">{p.text}</a>;
          default:
            return <span key={i}>{p.text}</span>;
        }
      })}
    </>
  );
}

const HEADING: Record<number, string> = {
  1: 'mt-2 mb-3 font-display text-[26px] font-extrabold leading-tight tracking-[-0.01em] text-ink',
  2: 'mt-8 mb-3 border-b border-line pb-1.5 font-display text-[20px] font-bold leading-tight text-ink scroll-mt-24',
  3: 'mt-5 mb-2 font-display text-[16px] font-bold text-ink',
};

function Block({ b }: { b: MdBlock }): ReactNode {
  switch (b.kind) {
    case 'heading': {
      const Tag = (`h${Math.min(6, b.level + 1)}` as 'h2');
      return <Tag id={`doc-${b.id}`} className={HEADING[b.level] ?? 'mt-4 mb-1.5 text-[14px] font-bold text-ink'}><Inline text={b.text} /></Tag>;
    }
    case 'paragraph':
      return <p className="my-2 text-[14px] leading-relaxed text-ink-2"><Inline text={b.text} /></p>;
    case 'list': {
      const Tag = b.ordered ? 'ol' : 'ul';
      return (
        <Tag className={cn('my-2 space-y-1 pl-5 text-[14px] leading-relaxed text-ink-2', b.ordered ? 'list-decimal' : 'list-disc')}>
          {b.items.map((it, i) => <li key={i}><Inline text={it} /></li>)}
        </Tag>
      );
    }
    case 'table':
      return (
        <div className="my-3 overflow-x-auto rounded-xl border border-line">
          <table className="w-full border-collapse text-left text-[13px]">
            <thead className="bg-surface-2">
              <tr>{b.header.map((h, i) => <th key={i} className="border-b border-line px-3 py-2 font-semibold text-ink"><Inline text={h} /></th>)}</tr>
            </thead>
            <tbody>
              {b.rows.map((r, i) => (
                <tr key={i} className="border-b border-line last:border-0">
                  {r.map((c, j) => <td key={j} className="px-3 py-1.5 align-top text-ink-2"><Inline text={c} /></td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'code':
      return <CodeBlock className="my-3" title={b.lang === 'mermaid' ? 'Diagram (Mermaid: paste into any Mermaid viewer)' : b.lang || 'code'} code={b.code} maxHeight={420} />;
    case 'quote':
      return <blockquote className="my-3 rounded-r-xl border-l-4 border-accent bg-accent-soft px-4 py-2 text-[13.5px] text-ink"><Inline text={b.text} /></blockquote>;
    default:
      return <hr className="my-6 border-line" />;
  }
}

export function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <div className={className}>
      {blocks.map((b, i) => <Block key={i} b={b} />)}
    </div>
  );
}
