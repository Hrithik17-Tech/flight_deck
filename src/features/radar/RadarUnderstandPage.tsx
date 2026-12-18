import { ArrowLeft, BookOpen, FlaskConical } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { MARKET_SIGNALS } from '../../data/marketSignals';
import { RADAR_SAMPLE_NOTE } from '../../data/opportunities';
import type { OpportunityKind } from '../../domain/opportunity';
import { layoutBlips, scopeInputs } from '../../domain/radarScope';
import { OPPORTUNITY_RADAR_PATH } from '../../domain/screens';
import { useMotionOn } from '../../store/hooks';
import { LinkButton } from '../../ui/Button';
import { Tabs } from '../../ui/Controls';
import { PageHeader, Section } from '../../ui/Layout';
import { BoardPanel } from './BoardPanel';
import { GrowthAutomations } from './GrowthAutomations';
import { GrowthFlow } from './GrowthFlow';
import { IdeaCard } from './IdeaCard';
import { LoopStrip } from './LoopStrip';
import { RadarScope } from './RadarScope';
import { ScoreHow } from './ScoreHow';
import { ScoutsPrivacy } from './ScoutsPrivacy';
import { SignalFeed } from './SignalFeed';
import { useGrowthAutomations } from './useGrowthAutomations';
import { useRadar } from './useRadar';
import { KIND_LABEL } from './wording';

const KIND_SUBTITLE: Record<OpportunityKind, string> = {
  leak: 'People we already reach, but lose: a learner nobody answers at night, an applicant who never comes back.',
  gap: 'Demand we can’t serve yet: a program nobody offers, an intake that is closed, an audience we don’t reach.',
  bet: 'New customers and new money the market scout found outside: universities, employers, schemes, tenders and the PW group.',
  threat: 'Moves by others that could cost us learners. Scored as value protected, so the board can weigh them against new work.',
};
const KINDS: readonly OpportunityKind[] = ['leak', 'gap', 'bet', 'threat'];
const anchorOf = (id: string): string => `idea-${id}`;
const FLASH_MS = 2500;
const JUMP_TRIES = 5;

/**
 * "Understand this module": the Opportunity Radar walkthrough on sample data (Stage 0 "Discover").
 * Every board move and automation here stays on this page; the live Radar, with cards and runs kept
 * on the server, is at OPPORTUNITY_RADAR_PATH. Super admin only, like the live Radar: closed to every
 * other sign-in by ScreenGate, and its agent and memory calls refused by the API.
 */
export function RadarUnderstandPage() {
  const view = useRadar();
  const growth = useGrowthAutomations(view.ideas);
  const [kind, setKind] = useState<OpportunityKind>('leak');
  const [flash, setFlash] = useState<{ id: string; seq: number }>();
  const smooth = useMotionOn();

  const blips = useMemo(() => layoutBlips(scopeInputs(view.ranked, MARKET_SIGNALS)), [view.ranked]);
  const boardIds = useMemo(() => new Set(view.board.map((o) => o.id)), [view.board]);
  const ofKind = (k: OpportunityKind) => view.ranked.filter((r) => r.idea.kind === k);

  const open = useCallback(
    (id: string) => {
      const idea = view.ideas.find((i) => i.id === id);
      if (!idea) return;
      setKind(idea.kind);
      setFlash((f) => ({ id, seq: (f?.seq ?? 0) + 1 }));
    },
    [view.ideas],
  );

  useEffect(() => {
    if (!flash) return undefined;
    let raf = 0;
    let tries = 0;
    // The card appears once its tab has rendered: look again on the next frames, a few times at most.
    const jump = () => {
      const el = document.getElementById(anchorOf(flash.id));
      if (el) el.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'center' });
      else if (++tries < JUMP_TRIES) raf = requestAnimationFrame(jump);
    };
    raf = requestAnimationFrame(jump);
    const timer = window.setTimeout(() => setFlash(undefined), FLASH_MS);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [flash, smooth]);

  return (
    <div>
      <PageHeader
        eyebrow="Opportunity Radar · understand this module"
        icon={<BookOpen size={14} />}
        title="How the Opportunity Radar works"
        lede="With the backlog cleared, the pipeline looks for what to build next: inside TLE, in every app, and in the market outside. Agents watch, score and draft. The monthly Opportunity Board decides. Try it here on sample data: nothing you do on this page is saved."
        actions={
          <LinkButton to={OPPORTUNITY_RADAR_PATH} variant="primary" icon={<ArrowLeft size={15} />} data-testid="radar-back-to-live">
            Back to the live Radar
          </LinkButton>
        }
      >
        <p className="mt-4 inline-flex max-w-full items-start gap-1.5 rounded-xl border border-[color-mix(in_srgb,var(--warn)_45%,transparent)] bg-[color-mix(in_srgb,var(--warn)_18%,transparent)] px-3 py-1.5 text-[13px] font-semibold text-warn-ink" data-testid="radar-sample-note">
          <FlaskConical size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
          {RADAR_SAMPLE_NOTE}
        </p>
      </PageHeader>

      <Section title="The radar" subtitle="Where each idea came from, and how close it is to being built. Pick a dot to see it.">
        <RadarScope blips={blips} ranked={view.ranked} signals={MARKET_SIGNALS} boardIds={boardIds} onOpen={open} />
      </Section>

      <Section title="This month’s board" subtitle="The three best-ranked ideas. Pick one to build it in two weeks; park one to keep it for next month.">
        <BoardPanel view={view} />
      </Section>

      <Section title="The growth crew" subtitle="Agents watch, score and draft. People decide, and make every contact outside TLE.">
        <GrowthFlow states={growth.states} />
      </Section>

      <Section id="radar-automations" title="Radar automations" subtitle="The Radar’s own automations, separate from Tech’s. Test one, then switch it on.">
        <GrowthAutomations view={growth} />
      </Section>

      <Section title="What the scouts saw outside" subtitle="Real public news from the market scout’s first runs. Each links to its source and to the idea it feeds.">
        <SignalFeed signals={MARKET_SIGNALS} ideas={view.ideas} onOpen={open} />
      </Section>

      <Section title="Every idea" subtitle={KIND_SUBTITLE[kind]}>
        <Tabs className="mb-4" value={kind} onChange={setKind} tabs={KINDS.map((k) => ({ id: k, label: k === 'bet' ? KIND_LABEL.bet : `${KIND_LABEL[k]}s`, count: ofKind(k).length }))} />
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {ofKind(kind).map((item) => <IdeaCard key={item.idea.id} item={item} anchorId={anchorOf(item.idea.id)} highlight={flash?.id === item.idea.id} />)}
        </div>
      </Section>

      <Section detail title="The loop" subtitle="Every idea takes the same six steps. A stopped idea keeps its lesson.">
        <LoopStrip ideas={view.ideas} />
      </Section>

      <Section title="How the score works" subtitle="Rupees from the Finance rate card, so the board compares like with like.">
        <ScoreHow />
      </Section>

      <Section detail title="Three scouts and the rules they follow" subtitle="What each scout reads, the nine Digivarsity signals, the nine outside watches, and the guardrails.">
        <ScoutsPrivacy />
      </Section>
    </div>
  );
}
