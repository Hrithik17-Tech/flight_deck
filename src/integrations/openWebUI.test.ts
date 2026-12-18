import { describe, expect, it, vi } from 'vitest';
import { agentForCrew, askAgent, checkAgents, MAX_REPLY_CHARS, RADAR_AGENTS, shortAgentName, tidyReply } from './openWebUI';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (data: unknown): Response => json({ success: true, data });
const err = (status: number, code: string, message: string): Response => json({ success: false, error: { code, message } }, status);

describe('which Radar crew members are AI agents in Open WebUI', () => {
  it('maps each AI crew member to its Open WebUI agent, and Flight Control to none', () => {
    expect(agentForCrew('scouts')?.id).toBe('flightdeck-market-scout');
    expect(agentForCrew('fit-size')?.id).toBe('flightdeck-fit-size');
    expect(agentForCrew('proposal')?.id).toBe('flightdeck-proposal');
    expect(agentForCrew('win-loss')?.id).toBe('flightdeck-win-loss');
    expect(agentForCrew('card-builder')?.id).toBe('flightdeck-card-builder');
    expect(agentForCrew('fc')).toBeUndefined();
    expect(RADAR_AGENTS).toHaveLength(6);
  });

  it('gives each a short name for the screen', () => {
    expect(shortAgentName(agentForCrew('scouts')!)).toBe('Market Scout');
  });
});

describe('tidying an agent’s reply', () => {
  it('makes it one paragraph', () => {
    expect(tidyReply('  Two signals matter.\n\nBoth are tenders.  ')).toBe('Two signals matter. Both are tenders.');
  });

  it('refuses anything that is not text', () => {
    for (const bad of [null, 42, {}, '   ']) expect(tidyReply(bad)).toBeNull();
  });

  it('caps a long reply', () => {
    const text = tidyReply('word '.repeat(400));
    expect(text?.length).toBeLessThanOrEqual(MAX_REPLY_CHARS);
    expect(text?.endsWith('…')).toBe(true);
  });
});

describe('asking an agent', () => {
  it('posts the job to FlightDeck’s API (never to Open WebUI itself) and returns its reply', async () => {
    const fetchImpl = vi.fn(async () => ok({ text: 'I would flag the stipend rise.' }));
    const r = await askAgent('flightdeck-market-scout', 'TEST. Job: check policy watch.', { fetchImpl });
    expect(r).toEqual({ ok: true, text: 'I would flag the stipend rise.' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/radar/agents/ask');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ agent: 'flightdeck-market-scout', prompt: 'TEST. Job: check policy watch.' });
  });

  it('passes on the API’s reason when it fails', async () => {
    expect(await askAgent('flightdeck-fit-size', 'x', { fetchImpl: async () => err(502, 'openwebui_failed', 'This agent is not in Open WebUI yet. Run npm run agents:sync on the server.') }))
      .toEqual({ ok: false, reason: expect.stringMatching(/agents:sync/) });
    expect(await askAgent('flightdeck-fit-size', 'x', { fetchImpl: async () => err(403, 'forbidden', 'Only the super admin can do this.') }))
      .toEqual({ ok: false, reason: 'Only the super admin can do this.' });
  });

  it('says it is not connected when no API answers (a page, not JSON)', async () => {
    const r = await askAgent('flightdeck-fit-size', 'x', { fetchImpl: async () => new Response('<!doctype html>', { status: 200, headers: { 'Content-Type': 'text/html' } }) });
    expect(r).toEqual({ ok: false, reason: expect.stringMatching(/not connected/i) });
  });

  it('says so when the API cannot be reached or is too slow, and when the reply is empty', async () => {
    expect(await askAgent('a', 'x', { fetchImpl: async () => { throw new TypeError('Failed to fetch'); } })).toEqual({ ok: false, reason: expect.stringMatching(/could not be reached/i) });
    expect(await askAgent('a', 'x', { fetchImpl: async () => { throw new DOMException('timed out', 'TimeoutError'); } })).toEqual({ ok: false, reason: expect.stringMatching(/too long/i) });
    expect(await askAgent('a', 'x', { fetchImpl: async () => ok({ text: '  ' }) })).toEqual({ ok: false, reason: expect.stringMatching(/not with a reply/) });
  });
});

describe('checking the agents are there', () => {
  it('lists which Radar agents Open WebUI has, and which are missing', async () => {
    const r = await checkAgents({ fetchImpl: async () => ok({ ready: ['flightdeck-market-scout', 'flightdeck-fit-size', 'gpt-4.1'], missing: [] }) });
    expect(r).toEqual({ ok: true, ready: ['flightdeck-market-scout', 'flightdeck-fit-size'], missing: ['flightdeck-proposal', 'flightdeck-win-loss', 'flightdeck-card-builder', 'flightdeck-news-scout'] });
  });

  it('reports not connected when the API is not there', async () => {
    const r = await checkAgents({ fetchImpl: async () => new Response('nope', { status: 404 }) });
    expect(r).toEqual({ ok: false, reason: expect.stringMatching(/not connected/i) });
  });
});
