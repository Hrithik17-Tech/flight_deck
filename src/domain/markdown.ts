/**
 * Just enough markdown for the Architecture Agent's document: headings, paragraphs, lists, tables,
 * quotes, rules and fenced code (Mermaid diagrams are fenced code). It returns plain data, never HTML,
 * so nothing in a document can run in the page.
 */

export type MdBlock =
  | { kind: 'heading'; level: number; text: string; id: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'table'; header: string[]; rows: string[][] }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'quote'; text: string }
  | { kind: 'rule' };

export type MdInline =
  | { kind: 'text'; text: string }
  | { kind: 'strong'; text: string }
  | { kind: 'em'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'link'; text: string; href: string };

export function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'section'
  );
}

const isTableRow = (l: string): boolean => /^\s*\|.*\|\s*$/.test(l);
const isDivider = (l: string): boolean => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
const cells = (l: string): string[] => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const LIST = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/;

export function parseMarkdown(md: string): MdBlock[] {
  // U+2028/U+2029 are line breaks to a regex's `.` but not to split('\n'): as spaces they can never stall a line.
  const lines = md.replace(/\r\n?/g, '\n').replace(/[\u2028\u2029]/g, ' ').split('\n');
  const out: MdBlock[] = [];
  const ids = new Map<string, number>();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const fence = /^\s*(```+|~~~+)\s*([\w-]*)/.exec(line);
    if (fence) {
      const close = fence[1] ?? '```';
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith(close)) {
        code.push(lines[i] ?? '');
        i += 1;
      }
      i += 1;
      out.push({ kind: 'code', lang: (fence[2] ?? '').toLowerCase(), code: code.join('\n') });
      continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      const text = h[2] ?? '';
      const base = slug(text);
      const n = ids.get(base) ?? 0;
      ids.set(base, n + 1);
      out.push({ kind: 'heading', level: (h[1] ?? '#').length, text, id: n ? `${base}-${n + 1}` : base });
      i += 1;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push({ kind: 'rule' });
      i += 1;
      continue;
    }
    if (isTableRow(line) && isDivider(lines[i + 1] ?? '')) {
      const header = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && isTableRow(lines[i] ?? '')) {
        rows.push(cells(lines[i] ?? ''));
        i += 1;
      }
      out.push({ kind: 'table', header, rows });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i] ?? '')) {
        quote.push((lines[i] ?? '').replace(/^\s*>\s?/, ''));
        i += 1;
      }
      out.push({ kind: 'quote', text: quote.join(' ').replace(/\[!\w+\]\s*/, '') });
      continue;
    }
    const li = LIST.exec(line);
    if (li) {
      const ordered = li[2] !== undefined;
      const items: string[] = [];
      while (i < lines.length) {
        const m = LIST.exec(lines[i] ?? '');
        if (m && (m[2] !== undefined) === ordered) {
          items.push(m[3] ?? '');
        } else if (/^\s{2,}\S/.test(lines[i] ?? '') && items.length > 0) {
          items[items.length - 1] += ` ${(lines[i] ?? '').trim()}`;
        } else {
          break;
        }
        i += 1;
      }
      out.push({ kind: 'list', ordered, items });
      continue;
    }
    // A paragraph always takes the line it starts on (no block above matched it), so the parser always moves
    // forward, even on a line a block test half-matches.
    const para: string[] = [line.trim()];
    i += 1;
    while (i < lines.length) {
      const l = lines[i] ?? '';
      if (!l.trim() || /^(#{1,6})\s/.test(l) || /^\s*(```|~~~)/.test(l) || LIST.test(l) || /^\s*>/.test(l) || (isTableRow(l) && isDivider(lines[i + 1] ?? ''))) break;
      para.push(l.trim());
      i += 1;
    }
    out.push({ kind: 'paragraph', text: para.join(' ') });
  }
  return out;
}

const INLINE = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\[[^\]]+\]\([^)\s]+\)|\*[^*\s][^*]*\*)/g;

/** Bold, italic, inline code and links. A link is kept only when it is https. */
export function parseInline(text: string): MdInline[] {
  const out: MdInline[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ kind: 'text', text: text.slice(last, at) });
    const t = m[0];
    if (t.startsWith('**') || t.startsWith('__')) out.push({ kind: 'strong', text: t.slice(2, -2) });
    else if (t.startsWith('`')) out.push({ kind: 'code', text: t.slice(1, -1) });
    else if (t.startsWith('[')) {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(t);
      const href = link?.[2] ?? '';
      out.push(/^https:\/\//i.test(href) ? { kind: 'link', text: link?.[1] ?? href, href } : { kind: 'text', text: link?.[1] ?? t });
    } else out.push({ kind: 'em', text: t.slice(1, -1) });
    last = at + t.length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}

/** The document's main sections (## headings), for its table of contents. */
export function sectionsOf(blocks: readonly MdBlock[]): { id: string; text: string }[] {
  return blocks.filter((b): b is Extract<MdBlock, { kind: 'heading' }> => b.kind === 'heading' && b.level === 2).map((b) => ({ id: b.id, text: b.text }));
}
