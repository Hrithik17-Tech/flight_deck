import { describe, expect, it, vi } from 'vitest';
import { agentForCrew, askAgent, checkAgents, MAX_REPLY_CHARS, OWUI_PROXY, RADAR_AGENTS, readCompletion, shortAgentName } from './openWebUI';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const completion = (content: unknown) => ({ choices: [{ message: { role: 'assistant', content } }] });

describe('which Radar crew members are AI agents in Open WebUI', () => {
  it('maps each AI crew member to its Open WebUI agent, and Flight Control to none', () => {
    expect(agentForCrew('scouts')?.id).toBe('flightdeck-market-scout');
    expect(agentForCrew('fit-size')?.id).toBe('flightdeck-fit-size');
    expect(agentForCrew('proposal')?.id).toBe('flightdeck-proposal');
    expect(agentForCrew('win-loss')?.id).toBe('flightdeck-win-loss');
    expect(agentForCrew('fc')).toBeUndefined();
    expect(RADAR_AGENTS).toHaveLength(4);
  });

  it('gives each a short name for the screen', () => {
    expect(shortAgentName(agentForCrew('scouts')!)).toBe('Market Scout');
  });
});

describe('reading an Open WebUI answer', () => {
  it('takes the first choice’s text, tidied', () => {
    expect(readCompletion(completion('  Two signals matter.\n\nBoth are tenders.  '))).toBe('Two signals matter. Both are tenders.');
  });

  it('refuses anything that is not a chat answer', () => {
    for (const bad of [null, 'text', {}, { choices: [] }, completion(42), completion('   ')]) expect(readCompletion(bad)).toBeNull();
  });

  it('caps a long answer', () => {
    const text = readCompletion(completion('word '.repeat(400)));
    expect(text?.length).toBeLessThanOrEqual(MAX_REPLY_CHARS);
    expect(text?.endsWith('…')).toBe(true);
  });
});

describe('asking an agent', () => {
  it('posts the job to the agent through FlightDeck’s proxy and returns its answer', async () => {
    const fetchImpl = vi.fn(async () => json(completion('I would flag the stipend rise.')));
    const r = await askAgent('flightdeck-market-scout', 'TEST. Job: check policy watch.', fetchImpl);
    expect(r).toEqual({ ok: true, text: 'I would flag the stipend rise.' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${OWUI_PROXY}/api/chat/completions`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ model: 'flightdeck-market-scout', stream: false, messages: [{ role: 'user', content: 'TEST. Job: check policy watch.' }] });
    expect(new Headers(init.headers).get('Authorization')).toBeNull();
  });

  it('says plainly when the agent is missing from Open WebUI', async () => {
    const r = await askAgent('flightdeck-fit-size', 'x', async () => json({ detail: 'Model not found' }, 400));
    expect(r).toEqual({ ok: false, reason: expect.stringMatching(/agents:sync/) });
  });

  it('says plainly when the key is refused', async () => {
    const r = await askAgent('flightdeck-fit-size', 'x', async () => json({ detail: 'Not authenticated' }, 401));
    expect(r).toEqual({ ok: false, reason: expect.stringMatching(/refused/i) });
  });

  it('says it is not connected when no proxy answers (a page, not JSON)', async () => {
    const r = await askAgent('flightdeck-fit-size', 'x', async () => new Response('<!doctype html>', { status: 200, headers: { 'Content-Type': 'text/html' } }));
    expect(r).toEqual({ ok: false, reason: expect.stringMatching(/not connected/i) });
  });

  it('says so when Open WebUI cannot be reached or is too slow', async () => {
    expect(await askAgent('a', 'x', async () => { throw new TypeError('Failed to fetch'); })).toEqual({ ok: false, reason: expect.stringMatching(/could not be reached/i) });
    expect(await askAgent('a', 'x', async () => { throw new DOMException('timed out', 'TimeoutError'); })).toEqual({ ok: false, reason: expect.stringMatching(/too long/i) });
  });
});

describe('checking the agents are there', () => {
  it('lists which Radar agents Open WebUI has, and which are missing', async () => {
    const r = await checkAgents(async () => json({ data: [{ id: 'gpt-4.1' }, { id: 'flightdeck-market-scout' }, { id: 'flightdeck-fit-size' }] }));
    expect(r).toEqual({ ok: true, ready: ['flightdeck-market-scout', 'flightdeck-fit-size'], missing: ['flightdeck-proposal', 'flightdeck-win-loss'] });
  });

  it('reports not connected when the proxy is not there', async () => {
    const r = await checkAgents(async () => new Response('nope', { status: 404 }));
    expect(r).toEqual({ ok: false, reason: expect.stringMatching(/not connected/i) });
  });
});
