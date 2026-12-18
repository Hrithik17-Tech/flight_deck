import { ArrowDownRight, ExternalLink, History } from 'lucide-react';
import { useState } from 'react';
import { isSafeSourceUrl, SECTORS, sectorOfSignal, WATCHES, type MarketSignal, type RadarSector, type SignalTone } from '../../domain/market';
import type { Opportunity } from '../../domain/opportunity';
import { useExpert } from '../../store/hooks';
import { Badge, type Tone } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Tabs } from '../../ui/Controls';

/** What the market scout saw outside: real public news, each with its link and the idea it feeds. */

const TONE: Record<SignalTone, { label: string; tone: Tone }> = {
  opportunity: { label: 'Opportunity', tone: 'good' },
  threat: { label: 'Threat', tone: 'bad' },
  watch: { label: 'Worth knowing', tone: 'neutral' },
};

/** In Simple view the feed starts with this many. */
const SIMPLE_LIMIT = 3;

type Filter = RadarSector | 'all';

interface SignalFeedProps {
  signals: readonly MarketSignal[];
  ideas: readonly Opportunity[];
  onOpen: (ideaId: string) => void;
}

function SignalCard({ signal, idea, onOpen }: { signal: MarketSignal; idea: Opportunity | undefined; onOpen: (id: string) => void }) {
  const t = TONE[signal.tone];
  return (
    <Card className="flex h-full flex-col" data-testid="market-signal">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={t.tone}>{t.label}</Badge>
        <Badge tone="memory">{signal.watch} · {WATCHES[signal.watch].name}</Badge>
        {signal.missed && <Badge tone="warn" icon={<History size={12} />}>Closed before we watched</Badge>}
        {signal.foundBy && <Badge tone="accent">Found by the {signal.foundBy}</Badge>}
      </div>
      <div className="mt-2 text-[12px] text-muted">{signal.on}</div>
      <h3 className="mt-0.5 text-[14.5px] font-bold leading-snug text-ink">{signal.headline}</h3>
      <p className="mt-1 text-[13px] text-ink-2">{signal.means}</p>
      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-2 pt-3">
        {isSafeSourceUrl(signal.sourceUrl) && (
          <a href={signal.sourceUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-accent hover:underline">
            {signal.sourceName} <ExternalLink size={12} aria-hidden="true" />
          </a>
        )}
        {idea ? (
          <Button size="sm" variant="ghost" icon={<ArrowDownRight size={14} />} onClick={() => onOpen(idea.id)}>Feeds: {idea.title}</Button>
        ) : (
          <span className="text-[12.5px] text-muted">Not an idea yet</span>
        )}
      </div>
    </Card>
  );
}

export function SignalFeed({ signals, ideas, onOpen }: SignalFeedProps) {
  const expert = useExpert();
  const [filter, setFilter] = useState<Filter>('all');
  const [showAll, setShowAll] = useState(false);
  const byId = new Map(ideas.map((o) => [o.id, o]));
  const present = SECTORS.filter((s) => signals.some((x) => sectorOfSignal(x) === s.id));
  const active: Filter = filter === 'all' || present.some((s) => s.id === filter) ? filter : 'all';
  const shown = active === 'all' ? signals : signals.filter((s) => sectorOfSignal(s) === active);
  const limited = expert || showAll ? shown : shown.slice(0, SIMPLE_LIMIT);
  return (
    <div>
      {expert && (
        <Tabs
          className="mb-4"
          value={active}
          onChange={(f) => {
            setFilter(f);
            setShowAll(false);
          }}
          tabs={[{ id: 'all' as Filter, label: 'All', count: signals.length }, ...present.map((s) => ({ id: s.id as Filter, label: s.label, count: signals.filter((x) => sectorOfSignal(x) === s.id).length }))]}
        />
      )}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {limited.map((s) => <SignalCard key={s.id} signal={s} idea={s.ideaId ? byId.get(s.ideaId) : undefined} onOpen={onOpen} />)}
      </div>
      {!expert && shown.length > SIMPLE_LIMIT && (
        <Button className="mt-4" size="sm" onClick={() => setShowAll((v) => !v)}>{showAll ? 'Show fewer' : `Show all ${shown.length}`}</Button>
      )}
    </div>
  );
}
