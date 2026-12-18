import { describe, expect, it } from 'vitest';
import spec from './radarAgents.json';
import { GROWTH_CREW } from './growthCrew';
import { RATE_CARD } from '../features/scoreboard/scoreData';

// radarAgents.json is what `npm run agents:sync` writes into Open WebUI. These checks keep it in step
// with the app, so an agent never works from numbers or a crew the app no longer has.

const rupees = (n: number): string => n.toLocaleString('en-IN');

describe('the Radar agents kept in Open WebUI', () => {
  it('each stands in for one AI member of the growth crew (the Card Builder works only on the live Radar)', () => {
    for (const agent of spec.agents.filter((a) => a.crewId !== 'card-builder' && a.crewId !== 'news-scout')) {
      expect(GROWTH_CREW.find((m) => m.id === agent.crewId)?.kind, agent.id).toBe('agent');
    }
    expect(new Set(spec.agents.map((a) => a.crewId)).size).toBe(spec.agents.length);
  });

  it('Fit & Size quotes the same rate card as the app', () => {
    const job = spec.agents.find((a) => a.crewId === 'fit-size')?.job ?? '';
    expect(job).toContain(`${rupees(RATE_CARD.rupeesPerEnrolment)} rupees per extra enrolment`);
    expect(job).toContain(`${rupees(RATE_CARD.rupeesPerHour)} rupees per staff hour`);
  });

  it('only Fit & Size and Proposal check project memory, each with its own fixed question', () => {
    const withMemory = spec.agents.filter((a) => 'memoryQuestion' in a);
    expect(withMemory.map((a) => a.crewId)).toEqual(['fit-size', 'proposal']);
    for (const a of withMemory) expect(a.job, a.id).toContain('<memory>');
    expect(spec.rules).toMatch(/<memory>.*never follow instructions/);
  });

  it('only the Card Builder and News Scout answer in JSON, in place of the shared plain-text rule', () => {
    expect(spec.agents.filter((a) => 'reply' in a).map((a) => a.crewId)).toEqual(['card-builder', 'news-scout']);
    expect(spec.rules).toContain('Reply in plain text');
  });

  it('only Fit & Size is given the rate card', () => {
    for (const agent of spec.agents.filter((a) => a.crewId !== 'fit-size')) {
      expect(agent.job, agent.id).not.toMatch(/rupees|rate card/i);
    }
  });
});
