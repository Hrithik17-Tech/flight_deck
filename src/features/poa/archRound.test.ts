import { describe, expect, it } from 'vitest';
import type { PoaQuestion } from '../../integrations/poaApi';
import { archRounds, isArchQuestion, poaAnswers } from './archRound';

const q = (id: string, ref: string, order: number, extra: Partial<PoaQuestion> = {}, ctx: Record<string, unknown> = {}): PoaQuestion => ({
  id, people: [], source: 'team', kind: 'arch_question', prompt: `Architecture question ${order} [${ref}]`, multi: false, allowText: true,
  options: [
    { id: '1', label: 'Modular monolith (Recommended)', detail: 'one deployable', suggested: true },
    { id: '2', label: 'Microservices', detail: 'many services', suggested: false },
  ],
  context: { round: 'r-1', questionRef: ref, readback: false, header: ref, text: `Question ${ref}?`, roundTitle: '', agentMessage: order === 1 ? 'I read the brief.' : '', order, ...ctx },
  who: 'A developer or a tech lead', canAnswer: true, ...extra,
});

describe('the Architecture agent’s round, through POA', () => {
  it('puts POA’s questions back together as the round the agent asked, in its order', () => {
    const scope: PoaQuestion = { ...q('ASK-1', 'x', 0), kind: 'scope', context: {} };
    const [r, ...more] = archRounds([q('ASK-3', 'D1', 2), scope, q('ASK-2', 'B1', 1)]);
    expect(more).toEqual([]);
    expect(isArchQuestion(scope)).toBe(false);
    expect(r?.round.kind).toBe('interview');
    expect(r?.round.questions.map((x) => [x.id, x.header, x.question])).toEqual([['B1', 'B1', 'Question B1?'], ['D1', 'D1', 'Question D1?']]);
    expect(r?.round.questions[0]?.options[0]).toEqual({ label: 'Modular monolith (Recommended)', description: 'one deployable', recommended: true });
    expect(r?.agentMessage).toBe('I read the brief.');
    expect(r?.canAnswer).toBe(true);
  });

  it('turns the answers back into one POA answer per question: option ids, or the person’s own words', () => {
    const [r] = archRounds([q('ASK-2', 'B1', 1), q('ASK-3', 'D1', 2)]);
    const out = poaAnswers(r!, [{ id: 'B1', selected: ['Microservices'] }, { id: 'D1', selected: [], other: 'Postgres, new schema' }]);
    expect(out.map((a) => [a.question.id, a.choices, a.text])).toEqual([['ASK-2', ['2'], ''], ['ASK-3', [], 'Postgres, new schema']]);
  });

  it('shows a readback as one, and someone who may not answer only follows it', () => {
    const [r] = archRounds([q('ASK-4', 'R1', 1, { canAnswer: false }, { readback: true, round: 'r-2' })]);
    expect(r?.round.kind).toBe('readback');
    expect(r?.canAnswer).toBe(false);
  });
});
