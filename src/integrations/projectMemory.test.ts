import { describe, expect, it, vi } from 'vitest';
import { askProjectMemory, memoryIdeas, MEMORY_PATH } from './projectMemory';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('the idea cards sent to project memory', () => {
  it('sends at most three, clipped to what the relay takes', () => {
    const ideas = Array.from({ length: 5 }, (_, i) => ({ title: `T${i}${'t'.repeat(200)}`, plain: 'p'.repeat(400) }));
    const sent = memoryIdeas(ideas);
    expect(sent).toHaveLength(3);
    expect(sent[0].title.length).toBe(120);
    expect(sent[0].plain.length).toBe(300);
  });
});

describe('asking project memory', () => {
  const ideas = [{ title: 'Desk', plain: 'Answer employers.' }];

  it('posts the agent and its cards to FlightDeck’s relay, never a key', async () => {
    const fetchImpl = vi.fn(async () => json({ text: 'It has /jobs.', verdict: 'partial', commit: 'wt-1', current: true }));
    const reply = await askProjectMemory('flightdeck-fit-size', ideas, fetchImpl);
    expect(reply).toEqual({ ok: true, answer: { text: 'It has /jobs.', verdict: 'partial', commit: 'wt-1', current: true } });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(MEMORY_PATH);
    expect(JSON.parse(String(init.body))).toEqual({ agent: 'flightdeck-fit-size', ideas });
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization/i);
  });

  it('says it is not set up when no relay answers', async () => {
    const reply = await askProjectMemory('flightdeck-fit-size', ideas, async () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }));
    expect(reply).toMatchObject({ ok: false, reason: expect.stringMatching(/not set up/) });
  });

  it('passes on the relay’s reason when project memory fails', async () => {
    const reply = await askProjectMemory('flightdeck-fit-size', ideas, async () => json({ detail: 'Project memory refused FlightDeck’s key.' }, 502));
    expect(reply).toEqual({ ok: false, reason: 'Project memory refused FlightDeck’s key.' });
  });

  it('drops a verdict or commit that does not look like one', async () => {
    const reply = await askProjectMemory('flightdeck-fit-size', ideas, async () => json({ text: 'Ok.', verdict: 'v'.repeat(40), commit: 'a b' }));
    expect(reply).toEqual({ ok: true, answer: { text: 'Ok.' } });
  });

  it('refuses an answer with no text', async () => {
    expect(await askProjectMemory('flightdeck-fit-size', ideas, async () => json({ verdict: 'partial' }))).toMatchObject({ ok: false });
  });

  it('never throws on a timeout or a dropped line', async () => {
    const slow = await askProjectMemory('flightdeck-fit-size', ideas, async () => { throw new DOMException('t', 'TimeoutError'); });
    expect(slow).toMatchObject({ ok: false, reason: expect.stringMatching(/too long/) });
    const down = await askProjectMemory('flightdeck-fit-size', ideas, async () => { throw new TypeError('fetch failed'); });
    expect(down).toMatchObject({ ok: false, reason: expect.stringMatching(/could not be reached/) });
  });
});
