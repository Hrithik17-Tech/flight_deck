import { describe, expect, it } from 'vitest';
import { parseInline, parseMarkdown, sectionsOf } from './markdown';

const DOC = `# Exam booking — architecture

Intro with **bold** and \`code\`.

## 1. Context
- one
- two
  continued

## 18. Mandatory standards compliance
| ID | Status | Note |
|---|---|---|
| SEC-01 | Met | TLS |

\`\`\`mermaid
graph TD
  A-->B
\`\`\`

> [!WARNING] Check this.

## 1. Context
1. again
`;

describe('the document’s markdown', () => {
  const blocks = parseMarkdown(DOC);

  it('reads headings, lists, tables, diagrams and quotes', () => {
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'paragraph', 'heading', 'list', 'heading', 'table', 'code', 'quote', 'heading', 'list']);
    expect(blocks[3]).toEqual({ kind: 'list', ordered: false, items: ['one', 'two continued'] });
    expect(blocks[5]).toEqual({ kind: 'table', header: ['ID', 'Status', 'Note'], rows: [['SEC-01', 'Met', 'TLS']] });
    expect(blocks[6]).toEqual({ kind: 'code', lang: 'mermaid', code: 'graph TD\n  A-->B' });
    expect(blocks[7]).toEqual({ kind: 'quote', text: 'Check this.' });
  });

  it('gives each main section its own id, even when two share a title', () => {
    expect(sectionsOf(blocks).map((s) => s.id)).toEqual(['1-context', '18-mandatory-standards-compliance', '1-context-2']);
  });

  it('keeps only https links, and never makes HTML', () => {
    const parts = parseInline('see [docs](https://x.in) or [bad](javascript:alert(1)) <b>hi</b>');
    expect(parts.filter((p) => p.kind === 'link')).toEqual([{ kind: 'link', text: 'docs', href: 'https://x.in' }]);
    expect(parts.map((p) => p.text).join('')).toContain('<b>hi</b>');
  });

  it('always moves forward, even on a heading with a hidden line separator (U+2028)', () => {
    const blocks = parseMarkdown('# Title\u2028with a separator\n\nText after.\u2029More.');
    expect(blocks[0]).toMatchObject({ kind: 'heading', level: 1, text: 'Title with a separator' });
    expect(blocks[1]).toEqual({ kind: 'paragraph', text: 'Text after. More.' });
  });

  it('finishes on any mix of block starts and odd characters', () => {
    const bits = ['#', '# ', '## x', '```', '~~~', '|a|', '|--|', '> q', '- i', '1. i', '---', '\u2028', '\u2029', '\u0085', '\t', 'text', ' ', '*', '|'];
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31);
    for (let n = 0; n < 300; n += 1) {
      const md = Array.from({ length: 12 }, () => Array.from({ length: 1 + (next() % 3) }, () => bits[next() % bits.length]).join('')).join('\n');
      expect(Array.isArray(parseMarkdown(md))).toBe(true);
    }
  });
});
