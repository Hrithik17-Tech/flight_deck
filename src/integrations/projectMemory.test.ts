import { describe, expect, it, vi } from 'vitest';
import { askProjectMemory, memoryIdeas } from './projectMemory';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (data: unknown): Response => json({ success: true, data });

describe('the idea cards sent to project memory', () => {
  it('sends at most three, cleaned and clipped to what the API takes, without their ids', () => {
    const ideas = Array.from({ length: 5 }, (_, i) => ({ id: `idea-${i}`, title: `T${i}${'t'.repeat(200)}`, plain: 'p'.repeat(400) }));
    const sent = memoryIdeas(ideas);
    expect(sent).toHaveLength(3);
    expect(sent[0].title.length).toBe(120);
    expect(sent[0].plain.length).toBe(300);
    expect(sent[0]).not.toHaveProperty('id');
    expect(memoryIdeas([{ title: 'Call 9876543210', plain: 'mail a@b.co' }])).toEqual([{ title: 'Call [number removed]', plain: 'mail [email removed]' }]);
  });
});

describe('asking project memory', () => {
  const ideas = [{ id: 'employer-desk', title: 'Desk', plain: 'Answer employers.' }];

  it('posts the agent, its cards and the story key to FlightDeck’s API', async () => {
    const fetchImpl = vi.fn(async () => ok({ text: 'It has /jobs.', verdict: 'partial', confidence: 'unconfirmed', commit: 'wt-1', current: true, projects: [] }));
    const reply = await askProjectMemory('flightdeck-fit-size', ideas, { fetchImpl });
    expect(reply).toEqual({ ok: true, answer: { text: 'It has /jobs.', verdict: 'partial', confidence: 'unconfirmed', commit: 'wt-1', current: true } });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/radar/memory/ask');
    expect(JSON.parse(String(init.body))).toEqual({ agent: 'flightdeck-fit-size', ideas: [{ title: 'Desk', plain: 'Answer employers.' }], task: 'RADAR-employer-desk' });
  });

  it('sends no story key when the card has no id', async () => {
    const fetchImpl = vi.fn(async () => ok({ text: 'Ok.' }));
    await askProjectMemory('flightdeck-fit-size', [{ title: 'Desk', plain: '' }], { fetchImpl });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).not.toHaveProperty('task');
  });

  it('says the server is not connected when no API answers', async () => {
    const reply = await askProjectMemory('flightdeck-fit-size', ideas, { fetchImpl: async () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }) });
    expect(reply).toMatchObject({ ok: false, reason: expect.stringMatching(/not connected/) });
  });

  it('passes on the API’s reason when project memory fails', async () => {
    const reply = await askProjectMemory('flightdeck-fit-size', ideas, { fetchImpl: async () => json({ success: false, error: { code: 'project_memory_failed', message: 'Project memory refused FlightDeck’s key.' } }, 502) });
    expect(reply).toEqual({ ok: false, reason: 'Project memory refused FlightDeck’s key.' });
  });

  it('drops a verdict, confidence or commit that does not look like one', async () => {
    const reply = await askProjectMemory('flightdeck-fit-size', ideas, { fetchImpl: async () => ok({ text: 'Ok.', verdict: 'v'.repeat(40), confidence: 'sure', commit: 'a b' }) });
    expect(reply).toEqual({ ok: true, answer: { text: 'Ok.' } });
  });

  it('refuses an answer with no text', async () => {
    expect(await askProjectMemory('flightdeck-fit-size', ideas, { fetchImpl: async () => ok({ verdict: 'partial' }) })).toMatchObject({ ok: false });
  });

  it('never throws on a timeout or a dropped line', async () => {
    const slow = await askProjectMemory('flightdeck-fit-size', ideas, { fetchImpl: async () => { throw new DOMException('t', 'TimeoutError'); } });
    expect(slow).toMatchObject({ ok: false, reason: expect.stringMatching(/too long/) });
    const down = await askProjectMemory('flightdeck-fit-size', ideas, { fetchImpl: async () => { throw new TypeError('fetch failed'); } });
    expect(down).toMatchObject({ ok: false, reason: expect.stringMatching(/could not be reached/) });
  });
});
