import { afterEach, describe, expect, it, vi } from 'vitest';
import { poa, PoaError } from './client';
import { driveMode } from './useLive';

function mockFetch(status = 200, body: unknown = { ok: true }) {
  const fn = vi.fn(async (_url: string, _init?: RequestInit) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('writes go to POA in its own format', () => {
  it('an answer posts the choices and the text to the question', async () => {
    const f = mockFetch();
    await poa.answer('RUN-1', 'ASK-1', ['R-001', 'R-003'], 'only these');
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('/poa/api/runs/RUN-1/asks/ASK-1/answer');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ choices: ['R-001', 'R-003'], text: 'only these' });
    expect((init?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
  });

  it('plan approval carries whether failed checks are accepted knowingly', async () => {
    const f = mockFetch();
    await poa.approvePlan('RUN-1', 'fine for the pilot', true);
    expect(JSON.parse(String(f.mock.calls[0][1]?.body))).toEqual({ reason: 'fine for the pilot', accept_issues: true });
  });

  it('a new request is sent as a form (files), without a JSON content type', async () => {
    const f = mockFetch(200, { run_id: 'RUN-9' });
    const fd = new FormData();
    fd.append('title', 'Leave report');
    const r = await poa.create(fd);
    expect(r.run_id).toBe('RUN-9');
    const init = f.mock.calls[0][1];
    expect(init?.body).toBe(fd);
    expect((init?.headers as Record<string, string>)['Content-Type']).toBeUndefined();
  });

  it('POA’s refusal comes back as a readable error, field by field for a 422', async () => {
    mockFetch(422, { detail: [{ loc: ['body', 'title'], msg: 'Field required' }] });
    await expect(poa.create(new FormData())).rejects.toMatchObject({ status: 422, message: 'title: Field required' });
    mockFetch(409, { detail: 'question ASK-1 is already answered' });
    const e = await poa.answer('RUN-1', 'ASK-1', [], 'x').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(PoaError);
    expect((e as PoaError).message).toBe('question ASK-1 is already answered');
  });
});

describe('the hosted POA is stepped only while POA itself has work', () => {
  it('POA’s own stages run one after another', () => {
    expect(driveMode('INTAKE_DONE')).toBe('stages');
    expect(driveMode('GAP_ANALYSED')).toBe('stages');
  });
  it('agent work is nudged every 15 s', () => {
    expect(driveMode('EXECUTING')).toBe('slow');
    expect(driveMode('HANDED_OFF')).toBe('slow');
  });
  it('never while a person decides, after an error, or when done', () => {
    expect(driveMode('AWAITING_PLAN_APPROVAL')).toBe('none');
    expect(driveMode('AWAITING_REQUESTER')).toBe('none');
    expect(driveMode('INTAKE_DONE', 'model down')).toBe('none');
    expect(driveMode('INTAKE_DONE', '', 'llm/0001')).toBe('none');
    expect(driveMode('COMPLETED')).toBe('none');
  });
});
