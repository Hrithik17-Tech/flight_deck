import { FlaskConical, Radar } from 'lucide-react';
import { useState } from 'react';
import { RADAR_SAMPLE_NOTE } from '../../data/opportunities';
import type { OpportunityKind } from '../../domain/opportunity';
import { Badge } from '../../ui/Badge';
import { Tabs } from '../../ui/Controls';
import { PageHeader, Section } from '../../ui/Layout';
import { BoardPanel } from './BoardPanel';
import { IdeaCard } from './IdeaCard';
import { LoopStrip } from './LoopStrip';
import { ScoreHow } from './ScoreHow';
import { ScoutsPrivacy } from './ScoutsPrivacy';
import { useRadar } from './useRadar';

const KIND_SUBTITLE: Record<OpportunityKind, string> = {
  leak: 'People we already reach, but lose: a learner nobody answers at night, an applicant who never comes back.',
  gap: 'Demand we can’t serve yet: a program nobody offers, an intake that is closed, an audience we don’t reach.',
};

/**
 * Opportunity Radar: Stage 0 "Discover". Unlisted on purpose (no menu entry, no screen list):
 * open it at #/opportunity-radar. Hidden, not secured.
 */
export function RadarPage() {
  const view = useRadar();
  const [kind, setKind] = useState<OpportunityKind>('leak');
  const ofKind = (k: OpportunityKind) => view.ranked.filter((r) => r.idea.kind === k);
  return (
    <div>
      <PageHeader
        eyebrow="Opportunity Radar"
        icon={<Radar size={14} />}
        title="New work that grows Digivarsity"
        lede="With the backlog cleared, the pipeline looks for what to build next: where we lose learners and employers, and demand we can’t serve yet. Agents propose. The monthly Opportunity Board decides."
      >
        <div className="mt-4">
          <Badge tone="warn" size="md" icon={<FlaskConical size={13} />}>{RADAR_SAMPLE_NOTE}</Badge>
        </div>
      </PageHeader>

      <Section title="The loop" subtitle="Every idea takes the same six steps. A stopped idea keeps its lesson.">
        <LoopStrip ideas={view.ideas} />
      </Section>

      <Section title="This month’s board" subtitle="The three best-ranked ideas. Pick one to build it in two weeks; park one to keep it for next month.">
        <BoardPanel view={view} />
      </Section>

      <Section title="Leaks and gaps" subtitle={KIND_SUBTITLE[kind]}>
        <Tabs
          className="mb-4"
          value={kind}
          onChange={setKind}
          tabs={[
            { id: 'leak', label: 'Leaks', count: ofKind('leak').length },
            { id: 'gap', label: 'Gaps', count: ofKind('gap').length },
          ]}
        />
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {ofKind(kind).map((item) => <IdeaCard key={item.idea.id} item={item} />)}
        </div>
      </Section>

      <Section title="How the score works" subtitle="Rupees from the Finance rate card, so the board compares like with like.">
        <ScoreHow />
      </Section>

      <Section detail title="Two scouts and the privacy rules" subtitle="What each scout reads, the nine Digivarsity signals, and the guardrails.">
        <ScoutsPrivacy />
      </Section>
    </div>
  );
}
