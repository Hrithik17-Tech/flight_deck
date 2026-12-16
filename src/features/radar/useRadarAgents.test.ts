import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GROWTH_AUTOMATIONS } from '../../data/growthCrew';
import { useRadarAgents } from './useRadarAgents';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const automation = (who: string) => GROWTH_AUTOMATIONS.find((a) => a.who === who)!;
const ideas = [{ title: 'Same-day employer desk', plain: 'Answer an employer the same day.' }];

/** A stand-in relay: Open WebUI's four agents, and project memory answering or failing. */
function relay(memory: 'answers' | 'fails') {
  const calls: { path: string; body?: { model?: string; messages?: { content: string }[] } }[] = [];
  const fetchStub = vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path: url, body });
    if (url.endsWith('/api/models')) return json({ data: ['flightdeck-market-scout', 'flightdeck-fit-size', 'flightdeck-proposal', 'flightdeck-win-loss'].map((id) => ({ id })) });
    if (url === '/memory/ask') return memory === 'answers' ? json({ text: 'The jobs table exists.', verdict: 'partial', commit: 'wt-1', current: true }) : json({ detail: 'Project memory refused FlightDeck’s key.' }, 502);
    return json({ choices: [{ message: { content: `Reply from ${body.model}.` } }] });
  });
  vi.stubGlobal('fetch', fetchStub);
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('handing a run to its agent', () => {
  it('asks project memory first for Fit & Size, then gives the agent the answer', async () => {
    const calls = relay('answers');
    const { result } = renderHook(() => useRadarAgents());
    result.current.consult(automation('fit-size'), 'run-1', 'Job now: score 1 card.', ideas);
    await waitFor(() => expect(result.current.notes['run-1']?.status).toBe('replied'));
    expect(calls.map((c) => c.path)).toEqual(['/owui/api/models', '/memory/ask', '/owui/api/chat/completions']);
    expect(calls[2].body?.messages?.[0].content).toContain('<memory>\nThe jobs table exists.\n</memory>');
    expect(result.current.notes['run-1']).toEqual({
      status: 'replied', agent: 'Fit & Size', text: 'Reply from flightdeck-fit-size.', memory: { used: true, verdict: 'partial', commit: 'wt-1', current: true },
    });
  });

  it('still runs the agent, from the card alone, when project memory fails', async () => {
    const calls = relay('fails');
    const { result } = renderHook(() => useRadarAgents());
    result.current.consult(automation('fit-size'), 'run-2', 'Job now: score 1 card.', ideas);
    await waitFor(() => expect(result.current.notes['run-2']?.status).toBe('replied'));
    expect(calls[2].body?.messages?.[0].content).toBe('Job now: score 1 card.');
    expect(result.current.notes['run-2']).toMatchObject({ memory: { used: false, reason: 'Project memory refused FlightDeck’s key.' } });
  });

  it('never asks project memory for Market Scout', async () => {
    const calls = relay('answers');
    const { result } = renderHook(() => useRadarAgents());
    result.current.consult(automation('scouts'), 'run-3', 'Job now: read 2 sources.', []);
    await waitFor(() => expect(result.current.notes['run-3']?.status).toBe('replied'));
    expect(calls.map((c) => c.path)).not.toContain('/memory/ask');
    expect(result.current.notes['run-3']).not.toHaveProperty('memory');
  });

  it('sends nothing for Flight Control’s own steps', async () => {
    const calls = relay('answers');
    const { result } = renderHook(() => useRadarAgents());
    await waitFor(() => expect(result.current.connection.status).toBe('checked'));
    result.current.consult(automation('fc'), 'run-4', 'Job now: file 1 pick.', ideas);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.map((c) => c.path)).toEqual(['/owui/api/models']);
    expect(result.current.notes['run-4']).toBeUndefined();
  });
});
