import { ArrowDownRight, ExternalLink } from 'lucide-react';
import { useMemo, useState, type ReactElement } from 'react';
import { isSafeSourceUrl, SECTORS, sectorOf, sectorOfSignal, WATCHES, type MarketSignal } from '../../domain/market';
import { STAGE_LABEL, type RankedOpportunity } from '../../domain/opportunity';
import type { Blip } from '../../domain/radarScope';
import { useMotionOn } from '../../store/hooks';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { ScopeSvg } from './ScopeSvg';
import { financeNote, KIND_LABEL, KIND_TONE, moneyLine, WindowChip } from './wording';

interface RadarScopeProps {
  blips: readonly Blip[];
  ranked: readonly RankedOpportunity[];
  signals: readonly MarketSignal[];
  boardIds: ReadonlySet<string>;
  onOpen: (ideaId: string) => void;
}

const sectorLabel = (id: string): string => SECTORS.find((s) => s.id === id)?.label ?? id;
const SIGNAL_PREFIX = 'signal:';

function IdeaDetail({ item, signals, onOpen }: { item: RankedOpportunity; signals: readonly MarketSignal[]; onOpen: (id: string) => void }) {
  const { idea } = item;
  const behind = signals.filter((s) => s.ideaId === idea.id);
  const note = financeNote(idea.needsFinanceLine);
  return (
    <>
      <div className="flex flex-wrap gap-1.5">
        <Badge tone={KIND_TONE[idea.kind]}>{KIND_LABEL[idea.kind]}</Badge>
        <Badge>{idea.parked ? 'Parked' : STAGE_LABEL[idea.stage]}</Badge>
        <Badge>{sectorLabel(sectorOf(idea))}</Badge>
      </div>
      <h3 className="mt-2 font-display text-[17px] font-bold leading-tight text-ink">{idea.title}</h3>
      <p className="mt-1 text-[13px] text-ink-2">{idea.plain}</p>
      <p className="mt-2 text-[13px] font-semibold text-ink">{moneyLine(item)}</p>
      {note && <p className="mt-0.5 text-[12.5px] text-muted">{note}</p>}
      {idea.windowCloses !== undefined && <div className="mt-2"><WindowChip closes={idea.windowCloses} /></div>}
      {behind.length > 0 && (
        <p className="mt-2 text-[12.5px] text-muted">
          From outside: {behind[0].headline}{behind.length > 1 ? ` (+${behind.length - 1} more)` : ''}
        </p>
      )}
      <Button className="mt-3" size="sm" icon={<ArrowDownRight size={14} />} onClick={() => onOpen(idea.id)}>Open its card</Button>
    </>
  );
}

function SignalDetail({ signal }: { signal: MarketSignal }) {
  return (
    <>
      <div className="flex flex-wrap gap-1.5">
        <Badge tone="memory">{signal.watch} · {WATCHES[signal.watch].name}</Badge>
        <Badge>{sectorLabel(sectorOfSignal(signal))}</Badge>
      </div>
      <h3 className="mt-2 font-display text-[17px] font-bold leading-tight text-ink">{signal.headline}</h3>
      <p className="mt-1 text-[13px] text-ink-2">{signal.means}</p>
      <p className="mt-2 text-[12.5px] text-muted">Not an idea yet. A person decides whether it is worth scoring.</p>
      {isSafeSourceUrl(signal.sourceUrl) && (
        <a href={signal.sourceUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-[12.5px] font-semibold text-accent hover:underline">
          {signal.sourceName}, {signal.on} <ExternalLink size={12} aria-hidden="true" />
        </a>
      )}
    </>
  );
}

function Legend() {
  const items: [string, ReactElement][] = [
    ['Opportunity', <circle key="o" cx={7} cy={7} r={5} fill="var(--accent)" />],
    ['Threat', <circle key="t" cx={7} cy={7} r={5} fill="var(--bad)" />],
    ['Outside signal, not an idea yet', <circle key="s" cx={7} cy={7} r={5} fill="var(--surface)" stroke="var(--ink-2)" strokeDasharray="2 2" />],
    ['On this month’s board', <circle key="b" cx={7} cy={7} r={5} fill="none" stroke="var(--accent)" strokeWidth={1.5} />],
  ];
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-[12px] text-muted">
      {items.map(([label, dot]) => (
        <li key={label} className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <svg width={14} height={14} aria-hidden="true">{dot}</svg>
          {label}
        </li>
      ))}
      <li className="whitespace-nowrap">Bigger dot: more rupees</li>
    </ul>
  );
}

/** The radar: every idea and loose outside signal as a dot, with the picked one explained alongside. */
export function RadarScope({ blips, ranked, signals, boardIds, onOpen }: RadarScopeProps) {
  const motionOn = useMotionOn();
  const byId = useMemo(() => new Map(ranked.map((r) => [r.idea.id, r])), [ranked]);
  const [picked, setPicked] = useState<string | undefined>(() => [...boardIds][0] ?? blips[0]?.id);
  const selectedId = blips.some((b) => b.id === picked) ? picked : blips[0]?.id;

  const ideaCount = blips.filter((b) => b.tone !== 'signal').length;
  const loose = signals.filter((s) => !s.ideaId).length;
  const signal = selectedId?.startsWith(SIGNAL_PREFIX) ? signals.find((s) => `${SIGNAL_PREFIX}${s.id}` === selectedId) : undefined;
  const item = !signal && selectedId ? byId.get(selectedId) : undefined;
  const perSector = SECTORS.map((s) => ({ ...s, count: blips.filter((b) => b.sector === s.id).length }));

  return (
    <Card className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]" data-testid="radar-scope">
      <div className="min-w-0">
        <ScopeSvg blips={blips} selectedId={selectedId} boardIds={boardIds} motionOn={motionOn} onSelect={setPicked} />
        <ul className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[12px] text-ink-2 sm:hidden">
          {perSector.map((s) => <li key={s.id} className="truncate">{s.label}: {s.count}</li>)}
        </ul>
      </div>
      <div className="flex min-w-0 flex-col gap-4">
        <p className="text-[14px] text-ink-2">
          <span className="font-semibold text-ink">{boardIds.size} {boardIds.size === 1 ? 'idea waits' : 'ideas wait'} for the board.</span>{' '}
          The scouts have {ideaCount} ideas on the radar and {signals.length} outside signals; {loose} {loose === 1 ? 'is' : 'are'} not an idea yet.
        </p>
        <div className="rounded-2xl border border-line bg-surface-2 p-4" aria-live="polite" data-testid="radar-selected">
          {item ? <IdeaDetail item={item} signals={signals} onOpen={onOpen} /> : signal ? <SignalDetail signal={signal} /> : <p className="text-[13px] text-muted">Pick a dot to see it here.</p>}
        </div>
        <Legend />
        <p className="text-[12px] text-muted">Rings, from the edge in: spotted, scored, then picked, building or testing.</p>
      </div>
    </Card>
  );
}
