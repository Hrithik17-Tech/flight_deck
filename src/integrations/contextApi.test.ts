import { afterEach, describe, expect, it, vi } from 'vitest';
import { missingTopics, fmtBytes, fmtSize } from '../features/radar/context/contextTopics';
import { setApiToken } from './api';
import { readContext, uploadFiles } from './contextApi';

const source = {
  id: '7', kind: 'file', title: 'Playbook', topic: 'offer', pinned: true, fileName: 'Playbook.docx', fileType: 'docx', sizeBytes: 2048,
  textChars: 1200, chunks: 1, truncated: false, masked: 0, version: 1, by: 'superadmin', createdAt: '2026-12-17T10:00:00.000Z', updatedAt: '2026-12-17T10:00:00.000Z',
};

afterEach(() => {
  vi.unstubAllGlobals();
  setApiToken(null);
});

describe('reading the business context', () => {
  it('keeps good sources and known topics, and falls back to safe limits', () => {
    const v = readContext({ sources: [source, { ...source, id: '8', topic: 'astrology' }], totals: { sources: 1, chars: 1200, byTopic: { offer: 1, astrology: 3 } } });
    expect(v.sources.map((s) => s.id)).toEqual(['7']);
    expect(v.sources[0]?.updatedAt).toBe(Date.parse('2026-12-17T10:00:00.000Z'));
    expect(v.totals).toEqual({ sources: 1, chars: 1200, byTopic: { offer: 1 } });
    expect(v.limits.maxFiles).toBe(8);
    expect(readContext(null).sources).toEqual([]);
  });

  it('says which topics are still empty, and sizes in people’s words', () => {
    expect(missingTopics({ business: 2, offer: 1 }).map((t) => t.id)).toEqual(['customers', 'process', 'goals', 'numbers', 'rules', 'words']);
    expect(fmtBytes(2_600_000)).toBe('2.5 MB');
    expect(fmtBytes(300)).toBe('1 KB');
    expect(fmtSize(12_000)).toBe('about 2,000 words');
  });
});

describe('uploading files', () => {
  it('sends a form (not JSON) with the topic, the pin and every file, signed in', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ success: true, data: { added: [source], failed: [{ fileName: 'x.png', reason: 'Can’t read this kind of file.' }] } }), { status: 201, headers: { 'content-type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    setApiToken('fd_token');
    const r = await uploadFiles([new File(['hello'], 'notes.txt'), new File(['x'], 'x.png')], 'process', true);
    expect(r).toMatchObject({ ok: true, data: { added: [{ id: '7' }], failed: [{ fileName: 'x.png' }] } });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/radar/context/files');
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBeUndefined();
    expect(headers.Authorization).toBe('Bearer fd_token');
    const body = init.body as FormData;
    expect(body.get('topic')).toBe('process');
    expect(body.get('pinned')).toBe('true');
    expect((body.getAll('files') as File[]).map((f) => f.name)).toEqual(['notes.txt', 'x.png']);
  });
});
