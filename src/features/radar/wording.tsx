import { Clock, Zap } from 'lucide-react';
import { rupeesShort } from '../../domain/format';
import { windowStatus } from '../../domain/market';
import type { OpportunityKind, RankedOpportunity } from '../../domain/opportunity';
import { fmtDate } from '../../domain/time';
import { useNow } from '../../store/hooks';
import { Badge, type Tone } from '../../ui/Badge';

/** Words and small pieces shared by the radar picture, the idea cards and the signal feed. */

export const KIND_LABEL: Readonly<Record<OpportunityKind, string>> = { leak: 'Leak', gap: 'Gap', bet: 'New business', threat: 'Threat' };
export const KIND_TONE: Readonly<Record<OpportunityKind, Tone>> = { leak: 'warn', gap: 'accent', bet: 'good', threat: 'bad' };

/** "₹8.1 lakh a year expected · first proof in 3 weeks", or why it has no score yet. */
export function moneyLine({ idea, score }: RankedOpportunity): string {
  if (idea.stage === 'spotted') return idea.scout === 'market' ? 'Scored once a person checks the signal.' : 'Scored after the baseline pull.';
  const weeks = `first proof in ${idea.weeksToProof} ${idea.weeksToProof === 1 ? 'week' : 'weeks'}`;
  const word = idea.kind === 'threat' ? 'protected' : 'expected';
  return `${rupeesShort(score.expectedPerYear)} a year ${word} · ${weeks}`;
}

/** Shown when part of the money has no line on the Finance rate card yet. */
export function financeNote(needsFinanceLine: string | undefined): string | undefined {
  return needsFinanceLine ? `Not counted yet: ${needsFinanceLine.toLowerCase()} needs a Finance line.` : undefined;
}

const days = (n: number): string => `${n} ${n === 1 ? 'day' : 'days'}`;

/** A closing window: fast lane under three weeks, a date otherwise, or passed. */
export function WindowChip({ closes }: { closes: number }) {
  const now = useNow();
  const w = windowStatus(closes, now);
  if (!w) return null;
  if (w.passed) return <Badge icon={<Clock size={12} />}>Window passed {fmtDate(closes)}</Badge>;
  if (w.fastLane) return <Badge tone="warn" icon={<Zap size={12} />}>Fast lane: {w.daysLeft === 0 ? 'closes today' : `${days(w.daysLeft)} left`}</Badge>;
  return <Badge icon={<Clock size={12} />}>Window {fmtDate(closes)} · {days(w.daysLeft)}</Badge>;
}
