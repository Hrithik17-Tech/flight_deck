import { Hourglass } from 'lucide-react';
import type { ReactNode } from 'react';
import { rupeesShort } from '../../domain/format';
import { STAGE_LABEL, type OpportunityStage, type RankedOpportunity, type RiskLevel } from '../../domain/opportunity';
import { useExpert } from '../../store/hooks';
import { Badge, type Tone } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { cn } from '../../ui/cn';
import { financeNote, KIND_LABEL, KIND_TONE, moneyLine, WindowChip } from './wording';

const RISK_TONE: Record<RiskLevel, Tone> = { low: 'good', medium: 'warn', high: 'bad' };
const STAGE_TONE: Record<OpportunityStage, Tone> = { spotted: 'neutral', scored: 'neutral', board_pick: 'accent', building: 'accent', testing: 'accent', scaled: 'good', killed: 'neutral' };

interface IdeaCardProps {
  item: RankedOpportunity;
  /** Pick / Park or next-stage buttons, when the seat may decide. */
  actions?: ReactNode;
  /** Position on this month's board, if it is on it. */
  place?: number;
  /** DOM id, so the radar and the signal feed can jump to this card. Set it on one copy only. */
  anchorId?: string;
  /** Briefly ringed after a jump. */
  highlight?: boolean;
  /** Shown under the facts, above the actions: the live Radar puts its sample note and agent replies here. */
  children?: ReactNode;
}

function Facts({ item }: { item: RankedOpportunity }) {
  const { idea, score } = item;
  const rows: [string, string][] = [
    [idea.kind === 'threat' ? 'Value at risk a year' : 'Value a year', rupeesShort(score.valuePerYear)],
    ['Confidence', `${idea.confidence} (${score.confidence})`],
    ['Risk factor', `${idea.risk} (${score.riskFactor})`],
    [idea.kind === 'threat' ? 'Protected a year' : 'Expected a year', rupeesShort(score.expectedPerYear)],
    ['First-year cost', rupeesShort(score.firstYearCost)],
    ['Net first year', rupeesShort(score.netFirstYear)],
    ['Rank (net ÷ weeks)', rupeesShort(score.rank)],
  ];
  return (
    <dl className="mt-3 space-y-0.5 text-[12px]">
      {rows.map(([k, v]) => (
        <div key={k} className="flex min-w-0 justify-between gap-3 border-b border-line/60 py-0.5">
          <dt className="truncate text-muted">{k}</dt>
          <dd className="shrink-0 whitespace-nowrap font-mono text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Sources({ item }: { item: RankedOpportunity }) {
  const { signals, watches = [], otherSources = [] } = item.idea;
  return (
    <div className="mt-3 flex flex-wrap gap-1.5">
      {signals.map((s) => <Badge key={s} tone="memory">{s}</Badge>)}
      {watches.map((w) => <Badge key={w} tone="memory">{w}</Badge>)}
      {otherSources.map((s) => <Badge key={s}>{s}</Badge>)}
    </div>
  );
}

/** One idea. Simple view: what it is, the expected (or protected) rupees and weeks to proof. Expert view adds the score sheet. */
export function IdeaCard({ item, actions, place, anchorId, highlight, children }: IdeaCardProps) {
  const expert = useExpert();
  const { idea } = item;
  const spotted = idea.stage === 'spotted';
  const note = financeNote(idea.needsFinanceLine);
  return (
    <Card
      id={anchorId}
      className={cn('flex h-full scroll-mt-24 flex-col transition-shadow', highlight && 'ring-2 ring-accent')}
      accent={place !== undefined ? 'var(--accent)' : undefined}
      data-testid="idea-card"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {place !== undefined && <Badge tone="accent">#{place} this month</Badge>}
        {idea.kind === 'bet' || idea.kind === 'threat' ? <Badge tone={KIND_TONE[idea.kind]}>{KIND_LABEL[idea.kind]}</Badge> : null}
        <Badge tone={STAGE_TONE[idea.stage]}>{idea.parked ? 'Parked' : STAGE_LABEL[idea.stage]}</Badge>
        <Badge tone={RISK_TONE[idea.risk]}>{idea.risk} risk</Badge>
        {idea.needsOutsideDecision && <Badge tone="wall" icon={<Hourglass size={12} />}>Needs outside decision</Badge>}
      </div>
      <h3 className="mt-2.5 font-display text-[16px] font-bold leading-tight text-ink">{idea.title}</h3>
      <p className="mt-1 text-[13px] text-ink-2">{idea.plain}</p>
      {idea.needsOutsideDecision && <p className="mt-1 text-[12.5px] text-muted">Waits for {idea.needsOutsideDecision} to say yes. Shown, never put on the board.</p>}
      <p className={cn('mt-2.5 text-[13px]', spotted ? 'text-muted' : 'font-semibold text-ink')}>{moneyLine(item)}</p>
      {note && <p className="mt-0.5 text-[12.5px] text-muted">{note}</p>}
      {idea.windowCloses !== undefined && <div className="mt-2"><WindowChip closes={idea.windowCloses} /></div>}
      {expert && <Sources item={item} />}
      {expert && !spotted && <Facts item={item} />}
      {children}
      {actions && <div className="mt-auto flex flex-wrap gap-2 pt-4">{actions}</div>}
    </Card>
  );
}
