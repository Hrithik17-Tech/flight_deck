import { describe, expect, it } from 'vitest';
import { liveCounts, liveRows } from './board';
import { TEAM_AGENTS, TEAM_STEPS, agentState, flightdeckStep, journeyIndex, rightNow, teamIndex, toMillis } from './mapping';
import asks from './fixtures/asks.json';
import flowBranched from './fixtures/flow_RUN-C01AF3.json';
import flowJira from './fixtures/flow_RUN-99EF8A.json';
import incidents from './fixtures/incidents.json';
import runs from './fixtures/runs.json';
import summary from './fixtures/summary.json';
import type { PoaAsk, PoaFlow, PoaIncident, PoaRun, PoaSummary } from './types';

// Real responses from a local POA seeded with four team requests (scratch seed, no secrets).
const R = runs as unknown as PoaRun[];
const S = summary as unknown as PoaSummary;
const A = asks as unknown as PoaAsk[];
const I = incidents as unknown as PoaIncident[];

describe('teamIndex', () => {
  it('follows POA statuses before the hand-off', () => {
    expect(teamIndex('CREATED', null)).toBe(0);
    expect(teamIndex('AWAITING_CLARIFICATION', null)).toBe(1);
    expect(teamIndex('AWAITING_PLAN_APPROVAL', null)).toBe(5);
    expect(teamIndex('COMPLETED', 'DELIVERED')).toBe(12);
  });
  it('places a waiting requester by the kind of question', () => {
    const ask = (kind: string) => [{ kind, answered: null, blocking: true } as PoaAsk];
    expect(teamIndex('AWAITING_REQUESTER', null, ask('scope'))).toBe(2);
    expect(teamIndex('AWAITING_REQUESTER', null, ask('project'))).toBe(3);
    expect(teamIndex('AWAITING_REQUESTER', null, ask('existing'))).toBe(4);
  });
  it('follows the team stage after the hand-off', () => {
    expect(teamIndex('HANDED_OFF', 'PLANNED')).toBe(6);
    expect(teamIndex('HANDED_OFF', 'JIRA_CREATED')).toBe(8);
    expect(teamIndex('HANDED_OFF', 'BRANCHED')).toBe(9);
    expect(teamIndex('HANDED_OFF', 'REWORK')).toBe(9);
    expect(teamIndex('HANDED_OFF', null)).toBe(6);
  });
  it('has no TDRF step: the plan goes straight to the Architecture agent', () => {
    expect(TEAM_STEPS).not.toContain('TDRF');
    expect(TEAM_STEPS[6]).toBe('Architecture');
    expect(TEAM_AGENTS.map((a) => a.id)).not.toContain('tdrf');
    expect(teamIndex('HANDED_OFF', 'TDRF_CREATED')).toBe(6);         // a request recorded before the change
    expect(rightNow({ status: 'HANDED_OFF', stage: 'PLANNED' }).title).toBe('With the Architecture agent');
  });
});

describe('journey and FlightDeck steps', () => {
  it('maps every team step to one of seven stages', () => {
    expect([0, 4, 5, 6, 7, 9, 12].map(journeyIndex)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
  it('draws coding as build and a cancelled request as not taken', () => {
    expect(flightdeckStep(9, 'HANDED_OFF')).toEqual({ stepId: 'build', status: 'in_build' });
    expect(flightdeckStep(9, 'CANCELLED').status).toBe('not_taken');
    expect(flightdeckStep(99, 'COMPLETED')).toEqual({ stepId: 'close', status: 'closed' });
  });
});

describe('rightNow', () => {
  it('names the requester when a blocking question is open', () => {
    const n = rightNow({ status: 'AWAITING_REQUESTER', stage: null }, { asks: A.filter((a) => a.run_id === 'RUN-44F7F1') });
    expect(n.who).toBe('person');
    expect(n.title).toBe('Waiting for the requester');
  });
  it('raises an agent error to a person', () => {
    const n = rightNow({ status: 'HANDED_OFF', stage: 'BRANCHED' }, flowBranched as unknown as PoaFlow);
    expect(n.who).toBe('person');
    expect(n.title).toBe('Problem with the Coding agent');
  });
  it('says who has the request next, with its latest status', () => {
    const f = flowJira as unknown as PoaFlow;
    const n = rightNow({ status: 'HANDED_OFF', stage: 'JIRA_CREATED' }, { ...f, agent_status: {} });
    expect(n).toMatchObject({ who: 'agent', title: 'With the Git agent' });
  });
  it('explains a request waiting for shared code', () => {
    const n = rightNow({ status: 'HANDED_OFF', stage: 'BRANCHED' }, { blocked_by: ['RUN-1'] });
    expect(n.title).toBe('Waiting for shared code');
    expect(n.detail).toContain('RUN-1');
  });
  it('treats delivered and cancelled as nobody’s move', () => {
    expect(rightNow({ status: 'COMPLETED', stage: 'DELIVERED' }, { blocked_by: ['RUN-1'] }).who).toBe('none');
    expect(rightNow({ status: 'CANCELLED', stage: null }).who).toBe('none');
  });
});

describe('agentState', () => {
  it('marks earlier agents done, the current one working and later ones later', () => {
    expect(agentState('jira', 9)).toBe('done');
    expect(agentState('coding', 9)).toBe('working');
    expect(agentState('coding', 9, null, true)).toBe('waiting');
    expect(agentState('testing', 9)).toBe('later');
  });
  it('shows an open problem on its agent', () => {
    expect(agentState('coding', 9, flowBranched as unknown as PoaFlow)).toBe('problem');
  });
});

describe('the board from real POA data', () => {
  const rows = liveRows(R, S, A, I);
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));

  it('has one row per request, newest first', () => {
    expect(rows).toHaveLength(R.length);
    const times = rows.map((r) => r.updatedAt);
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });
  it('puts each request on the right stage', () => {
    expect(byId['RUN-2BACAF']).toMatchObject({ idx: 12, status: 'closed', now: { who: 'none' } });
    expect(byId['RUN-99EF8A']).toMatchObject({ idx: 8, stepId: 'branch' });
    expect(byId['RUN-C01AF3']).toMatchObject({ idx: 9, problems: 1, now: { who: 'person' } });
    expect(byId['RUN-44F7F1']).toMatchObject({ idx: 2, questions: 1, now: { who: 'person' } });
  });
  it('counts what needs attention', () => {
    expect(liveCounts(rows)).toEqual({ inProgress: 3, withAgents: 1, waitingForPerson: 2, problems: 1 });
  });
  it('reads POA times in both forms', () => {
    expect(toMillis(1700000000)).toBe(1700000000000);
    expect(toMillis('2026-01-01T00:00:00+00:00')).toBe(Date.UTC(2026, 0, 1));
    expect(toMillis('')).toBe(0);
    expect(toMillis(1_000_000)).toBe(0);
  });
});
