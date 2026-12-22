import { describe, expect, it } from 'vitest';
import type { ArchRound, ArchSession } from '../integrations/architectureApi';
import { answersFrom, approvalFor, defaultPicks, designFromRequest, needsArchitect, phaseOf, runBadge, setOther, togglePick } from './architecture';
import { buildScenario } from '../data/scenario';

const round: ArchRound = {
  title: 'Round 2 · B Shape',
  kind: 'interview',
  questions: [
    { id: 'B1', header: 'Style', question: 'How should it be built?', multiSelect: false, options: [
      { label: 'Modular monolith (Recommended)', description: 'Team of 6', recommended: true },
      { label: 'Microservices', description: '', recommended: false },
    ] },
    { id: 'E2', header: 'Sign-in', question: 'Which sign-in?', multiSelect: true, options: [
      { label: 'OTP', description: '', recommended: true },
      { label: 'SSO', description: '', recommended: true },
      { label: 'Password', description: '', recommended: false },
    ] },
  ],
};

const session = (over: Partial<ArchSession>): ArchSession => ({ status: 'awaiting_input', waitingForAnswers: true, events: [], ...over });

describe('answering a round', () => {
  it('starts from the agent’s recommendations, one per single-choice question', () => {
    expect(defaultPicks(round)).toEqual({ B1: { selected: ['Modular monolith (Recommended)'], other: '' }, E2: { selected: ['OTP', 'SSO'], other: '' } });
  });

  it('replaces a single choice, toggles a multiple one, and lets own words replace a single choice', () => {
    let p = togglePick(defaultPicks(round), 'B1', 'Microservices', false);
    expect(p.B1?.selected).toEqual(['Microservices']);
    p = togglePick(p, 'E2', 'SSO', true);
    expect(p.E2?.selected).toEqual(['OTP']);
    p = setOther(p, 'B1', 'Two services', false);
    expect(p.B1).toEqual({ selected: [], other: 'Two services' });
    expect(answersFrom(round, p)).toEqual({ ok: true, answers: [{ id: 'B1', selected: [], other: 'Two services' }, { id: 'E2', selected: ['OTP'] }] });
  });

  it('names the first question left unanswered', () => {
    const p = togglePick(togglePick(defaultPicks(round), 'E2', 'OTP', true), 'E2', 'SSO', true);
    expect(answersFrom(round, p)).toEqual({ ok: false, missing: 'Sign-in' });
  });
});

describe('where a run stands', () => {
  it('moves through digest, interview, readback, document and sign-off', () => {
    expect(phaseOf('starting', null)).toBe(0);
    expect(phaseOf('awaiting_input', session({ events: [{ type: 'questions', round }] }))).toBe(1);
    expect(phaseOf('awaiting_input', session({ events: [{ type: 'questions', round: { ...round, kind: 'readback' } }] }))).toBe(2);
    const doc = { filename: 'a.md', markdown: '# A', version: 1, keyDecisions: [], openQuestions: [] };
    expect(phaseOf('completed', session({ document: doc }))).toBe(4);
    expect(phaseOf('completed', session({ document: doc, approval: { decision: 'approved', decidedBy: 'Farah', documentVersion: 1 } }))).toBe(5);
    // A sign-off on another version (or on none named) does not finish the run: the new version waits for its own.
    expect(phaseOf('completed', session({ document: { ...doc, version: 2 }, approval: { decision: 'approved', decidedBy: 'Farah', documentVersion: 1 } }))).toBe(4);
    expect(phaseOf('completed', session({ document: doc, approval: { decision: 'approved', decidedBy: 'Farah' } }))).toBe(4);
  });

  it('counts a sign-off only for the version it was given on', () => {
    const a = { decision: 'approved' as const, decidedBy: 'Farah', documentVersion: 2 };
    expect(approvalFor(a, 2)).toBe(a);
    expect(approvalFor(a, 3)).toBeUndefined();
    expect(approvalFor({ ...a, documentVersion: undefined }, 2)).toBeUndefined();
    expect(approvalFor(a, undefined)).toBeUndefined();
    expect(approvalFor(undefined, 2)).toBeUndefined();
  });

  it('shows the decision once there is one', () => {
    expect(runBadge('completed', null).label).toBe('Document ready');
    expect(runBadge('completed', 'approved').label).toBe('Signed off (H2)');
    expect(runBadge('awaiting_input', null).tone).toBe('warn');
  });
});

describe('requests that need an architect', () => {
  const requests = buildScenario('pilot').requests;

  it('finds TDRF-1065 in the demo, and fills a design from it', () => {
    const r = requests.find((x) => x.key === 'TDRF-1065');
    expect(r && needsArchitect(r)).toBe(true);
    const d = designFromRequest(r!);
    expect(d).toMatchObject({ title: 'Online exam-centre booking for learners', requestRef: 'TDRF-1065', existing: [{ name: 'lms_portal' }] });
    expect(d.build).toContain('300 centres');
  });

  it('leaves ordinary requests alone', () => {
    expect(requests.find((x) => x.key === 'TDRF-1042' && needsArchitect(x))).toBeUndefined();
  });
});
