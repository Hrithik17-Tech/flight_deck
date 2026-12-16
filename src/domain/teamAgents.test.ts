import { describe, expect, it } from 'vitest';
import { SEED_AGENTS } from '../data/agents';
import { SEED_SUBAGENTS } from '../data/subagents';
import { buildScenario } from '../data/scenario';
import { buildById, buildsFor, COVERAGE, TEAM_BUILDS, TEAM_CONFLICTS, TEAM_DECISIONS, TEAM_PATTERNS } from './teamAgents';

const agentIds = new Set(SEED_AGENTS.map((a) => a.id));

describe('team builds', () => {
  it('every build fills agents that exist on the floor', () => {
    for (const b of TEAM_BUILDS) {
      expect(b.fills.length).toBeGreaterThan(0);
      for (const f of b.fills) expect(agentIds.has(f.agentId), `${b.id} → ${f.agentId}`).toBe(true);
      expect(b.flow.length).toBeGreaterThan(2);
      expect(b.source.file).toMatch(/^agent-cards\/sources\//);
    }
    expect(buildById('poa')?.status).toBe('live');
    expect(buildById('coding-agent')?.status).toBe('built');
    expect(buildsFor('coding').map((b) => b.id)).toEqual(['build-agent', 'coding-agent']);
    expect(buildById('testing-agent')?.status).toBe('built');
    expect(buildById('handoff-agent')?.status).toBe('built');
    expect(buildsFor('testing').map((b) => b.id)).toContain('testing-agent');
    expect(buildsFor('uxui').map((b) => b.id)).toEqual(['uiux-design']);
  });

  it('coverage rows point at real agents and every conflict carries sources and a fix', () => {
    for (const r of COVERAGE) if (r.agentId) expect(agentIds.has(r.agentId)).toBe(true);
    for (const c of TEAM_CONFLICTS) {
      expect(c.sources.length).toBeGreaterThan(0);
      expect(c.fix.length).toBeGreaterThan(20);
    }
    expect(new Set(TEAM_CONFLICTS.map((c) => c.id)).size).toBe(TEAM_CONFLICTS.length);
    expect(TEAM_CONFLICTS.filter((c) => c.severity === 'high').length).toBeGreaterThanOrEqual(3);
    expect(TEAM_PATTERNS.length).toBeGreaterThan(4);
    expect(TEAM_DECISIONS.length).toBeGreaterThan(3);
  });

  it('the team builds join the pilot honestly (shadow and trial, not live)', () => {
    const s = buildScenario('pilot');
    const status = (id: string) => s.agents.find((a) => a.id === id)?.status;
    expect(status('poa')).toBe('shadow');
    expect(status('context-agent')).toBe('trial');
    expect(status('architecture')).toBe('trial');
    expect(buildScenario('scale').agents.find((a) => a.id === 'poa')?.status).toBe('live');
    const subs = new Map(s.subagents.map((x) => [x.id, x]));
    expect(subs.get('poa-verifier')?.usedBy).toEqual(['poa']);
    expect(subs.get('build-sandbox')?.status).toBe('draft');
    for (const a of SEED_AGENTS) for (const id of a.subagentIds) expect(SEED_SUBAGENTS.some((x) => x.id === id), `${a.id} uses ${id}`).toBe(true);
  });

  it('no seeded message, question or artifact is dated in the future', () => {
    for (const era of ['pilot', 'scale', 'company', 'unified'] as const) {
      const s = buildScenario(era);
      for (const r of s.requests) {
        for (const m of r.messages) expect(m.at, `${r.key} ${m.type}`).toBeLessThanOrEqual(s.now);
        for (const a of r.artifacts) expect(a.at, `${r.key} ${a.kind}`).toBeLessThanOrEqual(s.now);
        if (r.question) expect(r.question.askedAt).toBeLessThanOrEqual(s.now);
        expect(r.createdAt).toBeLessThanOrEqual(s.now);
      }
    }
  });

  it('the Architecture Agent interviews the tech lead on TDRF-1065', () => {
    const r = buildScenario('pilot').requests.find((x) => x.id === 'r-1065');
    expect(r?.stepState).toBe('question');
    expect(r?.question?.fromAgentId).toBe('architecture');
    expect(r?.question?.toRole).toBe('tech_lead');
    expect(r?.question?.options?.[0]).toMatch(/recommended/);
  });
});
