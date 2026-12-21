import type { ArchRound, GivenAnswer } from '../../integrations/architectureApi';
import type { PoaQuestion } from '../../integrations/poaApi';

/**
 * The Architecture agent's questions reach FlightDeck through POA: one POA question per item, each carrying its round.
 * Here they are put back together as the round the agent asked (Raj's question-round screen shows it), and the
 * answers are turned back into one POA answer per question. Developers answer here, never on the agent's own page.
 */

export interface PoaArchRound {
  key: string;
  round: ArchRound;
  /** The agent's own words before its questions. */
  agentMessage: string;
  /** The POA question behind each of the agent's question ids. */
  questions: Record<string, PoaQuestion>;
  canAnswer: boolean;
  who: string;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export const isArchQuestion = (q: PoaQuestion): boolean => q.kind === 'arch_question' && str(q.context.round) !== '' && str(q.context.questionRef) !== '';

/** Open architecture questions grouped by round, in the agent's order. */
export function archRounds(open: PoaQuestion[]): PoaArchRound[] {
  const groups = new Map<string, PoaQuestion[]>();
  for (const q of open.filter(isArchQuestion)) {
    const k = str(q.context.round);
    groups.set(k, [...(groups.get(k) ?? []), q]);
  }
  return [...groups.entries()].map(([key, qs]) => {
    const sorted = [...qs].sort((a, b) => Number(a.context.order ?? 0) - Number(b.context.order ?? 0));
    const readback = sorted.some((q) => q.context.readback === true);
    return {
      key,
      agentMessage: sorted.map((q) => str(q.context.agentMessage)).find((m) => m) ?? '',
      canAnswer: sorted.every((q) => q.canAnswer),
      who: sorted[0]?.who ?? '',
      questions: Object.fromEntries(sorted.map((q) => [str(q.context.questionRef), q])),
      round: {
        title: str(sorted[0]?.context.roundTitle) || (readback ? 'Check before the document is written' : 'The Architecture agent’s questions'),
        kind: readback ? 'readback' : 'interview',
        questions: sorted.map((q) => ({
          id: str(q.context.questionRef),
          header: str(q.context.header),
          question: str(q.context.text) || q.prompt,
          multiSelect: q.multi,
          options: q.options.map((o) => ({ label: o.label, description: o.detail, recommended: o.suggested })),
        })),
      },
    };
  });
}

/** The answers to the round as POA answers: option ids by label, the person's own words as text. */
export function poaAnswers(r: PoaArchRound, answers: GivenAnswer[]): { question: PoaQuestion; choices: string[]; text: string }[] {
  return answers.flatMap((a) => {
    const q = r.questions[a.id];
    if (!q) return [];
    const choices = a.selected.map((label) => q.options.find((o) => o.label === label)?.id).filter((x): x is string => !!x);
    return [{ question: q, choices, text: a.other?.trim() ?? '' }];
  });
}
