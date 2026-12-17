import { BookMarked, BookOpen, Bot, Loader2, Newspaper, Plus, Radar, RefreshCw, Telescope } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { OPPORTUNITY_RADAR_CONTEXT_PATH, OPPORTUNITY_RADAR_UNDERSTAND_PATH } from '../../../domain/screens';
import type { AutomationId } from '../../../integrations/radarApi';
import type { OpportunityKind } from '../../../domain/opportunity';
import { layoutBlips, scopeInputs } from '../../../domain/radarScope';
import type { LiveIdea } from '../../../integrations/radarApi';
import { useExpert, useMotionOn } from '../../../store/hooks';
import { Button, LinkButton } from '../../../ui/Button';
import { ScrollLink } from '../../../ui/ScrollLink';
import { Tabs } from '../../../ui/Controls';
import { EmptyState, PageHeader, Section } from '../../../ui/Layout';
import { RadarScope } from '../RadarScope';
import { SignalFeed } from '../SignalFeed';
import { KIND_LABEL } from '../wording';
import { ActivityList } from './ActivityList';
import { AddSignalModal } from './AddSignalModal';
import { AgentsPanel } from './AgentsPanel';
import { AutomationsPanel } from './AutomationsPanel';
import { DeleteCardModal } from './DeleteCardModal';
import { CaseFileDrawer } from './CaseFileDrawer';
import { LiveBoard } from './LiveBoard';
import { LiveIdeaCard, type CardHandlers } from './LiveIdeaCard';
import { JOB_INFO, latestRunByIdea, latestSizing } from './liveRadar';
import { NewIdeaModal } from './NewIdeaModal';
import { RunNote } from './RunNote';
import { ScoreModal } from './ScoreModal';
import { SimpleRadar } from './SimpleRadar';
import { autoKey, SCAN_KEY, useLiveRadar } from './useLiveRadar';

const KINDS: readonly OpportunityKind[] = ['leak', 'gap', 'bet', 'threat'];

/** Quick jumps under the title: the page is long, and the automations must be easy to find. */
const JUMPS: readonly { id: string; label: string }[] = [
  { id: 'radar-live-automations', label: 'Automations: agents build cards' },
  { id: 'radar-live-board', label: 'This month’s board' },
  { id: 'radar-live-cards', label: 'Every card' },
  { id: 'radar-live-signals', label: 'Outside signals' },
  { id: 'radar-live-activity', label: 'Agent activity' },
];
const anchorOf = (id: string): string => `live-idea-${id}`;
const FLASH_MS = 2500;
const JUMP_TRIES = 5;

function UnderstandButton() {
  return (
    <LinkButton to={OPPORTUNITY_RADAR_UNDERSTAND_PATH} icon={<BookOpen size={15} />} data-testid="radar-understand">
      Understand this module
    </LinkButton>
  );
}

/**
 * Next to the signals: run an automation from here. Untested, it runs a test (saves or builds nothing,
 * shows what it would); tested, it runs for real. Same rules and daily caps as the automations panel.
 */
function AutomationButton({ radar, id, test, run, testId, primary, icon }: { radar: ReturnType<typeof useLiveRadar>; id: AutomationId; test: string; run: string; testId: string; primary?: boolean; icon: ReactNode }) {
  const auto = radar.automations?.automations.find((a) => a.id === id);
  const busy = radar.busy.has(autoKey(id));
  const tested = auto?.testedAt !== undefined;
  return (
    <Button
      size="sm"
      variant={primary ? 'primary' : 'secondary'}
      icon={busy ? <Loader2 size={14} className="animate-spin" /> : icon}
      disabled={!auto || busy || (tested && auto.realRunsToday >= auto.maxRealRunsPerDay)}
      onClick={() => radar.pressAutomation(id, !tested)}
      data-testid={testId}
    >
      {tested ? run : test}
    </Button>
  );
}

/** Jump to a card (from the radar or a signal): switch to its tab, scroll to it, ring it briefly. */
function useJumpToCard(ideas: readonly LiveIdea[], setKind: (k: OpportunityKind) => void) {
  const [flash, setFlash] = useState<{ id: string; seq: number }>();
  const smooth = useMotionOn();
  const open = useCallback(
    (id: string) => {
      const idea = ideas.find((i) => i.id === id);
      if (!idea) return;
      setKind(idea.kind);
      setFlash((f) => ({ id, seq: (f?.seq ?? 0) + 1 }));
    },
    [ideas, setKind],
  );
  useEffect(() => {
    if (!flash) return undefined;
    let raf = 0;
    let tries = 0;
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
  return { open, flashId: flash?.id };
}

/**
 * The live Opportunity Radar (super admin only). Cards, outside signals and every agent run are kept
 * on FlightDeck's server. Agents work only when a person presses a job; Fit & Size and Proposal check
 * the team's project memory first. The walkthrough on sample data is behind "Understand this module".
 */
export function LiveRadarPage() {
  const radar = useLiveRadar();
  const expert = useExpert();
  const [kind, setKind] = useState<OpportunityKind>('leak');
  const [scoringId, setScoringId] = useState<string | null>(null);
  const [caseId, setCaseId] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [addingIdea, setAddingIdea] = useState(false);
  const [addingSignal, setAddingSignal] = useState(false);
  const jump = useJumpToCard(radar.ideas, setKind);

  const latest = useMemo(() => latestRunByIdea(radar.runs), [radar.runs]);
  const lastScan = radar.runs.find((r) => r.job === 'scan');
  const blips = useMemo(() => layoutBlips(scopeInputs(radar.ranked, radar.signals)), [radar.ranked, radar.signals]);
  const boardIds = useMemo(() => new Set(radar.board.map((o) => o.id)), [radar.board]);
  const handlers: CardHandlers = useMemo(
    () => ({ run: radar.run, openScore: (i) => setScoringId(i.id), openCase: (i) => setCaseId(i.id), openDelete: (i) => setDeleteId(i.id) }),
    [radar.run],
  );
  const deleting = radar.ideas.find((i) => i.id === deleteId) ?? null;
  const scoring = radar.ideas.find((i) => i.id === scoringId) ?? null;
  const sizing = scoring ? latestSizing(radar.runs, scoring.id) : undefined;
  const caseIdea = radar.ideas.find((i) => i.id === caseId) ?? null;
  const ofKind = (k: OpportunityKind) => radar.ranked.filter((r) => r.idea.kind === k);
  const samples = radar.ideas.filter((i) => i.sample && i.stage !== 'spotted').length;
  const scanning = radar.busy.has(SCAN_KEY);
  const openSignals = radar.signals.filter((x) => !x.missed).length;

  const header = (
    <PageHeader
      eyebrow="Opportunity Radar"
      icon={<Radar size={14} />}
      title="New work that grows TLE"
      lede={
        expert
          ? 'Cards, outside signals and every agent run are saved on FlightDeck’s server. Fit & Size and Proposal check the team’s project memory first. Agents suggest, people decide.'
          : 'Agents look for opportunities in the news and in TLE’s own apps, and turn them into ideas. You decide which are worth building.'
      }
      actions={
        <>
          <LinkButton to={OPPORTUNITY_RADAR_CONTEXT_PATH} icon={<BookMarked size={15} />} data-testid="radar-context-link">
            {expert ? 'Business context' : 'Teach the agents'}
          </LinkButton>
          <UnderstandButton />
          {radar.load.status === 'ready' && <Button variant="primary" icon={<Plus size={15} />} onClick={() => setAddingIdea(true)}>{expert ? 'New idea' : 'Add an idea'}</Button>}
          {expert && <Button variant="ghost" icon={<RefreshCw size={15} />} onClick={radar.reload} aria-label="Reload the board">Reload</Button>}
        </>
      }
    >
      {radar.load.status === 'ready' && expert && (
        <nav aria-label="On this page" className="mt-4 flex flex-wrap gap-2" data-testid="radar-jumps">
          {JUMPS.map((j) => (
            <ScrollLink key={j.id} targetId={j.id} className="rounded-full border border-line-2 bg-surface px-3 py-1 text-[12.5px] font-semibold text-ink-2 hover:border-accent hover:text-ink">
              {j.label}
            </ScrollLink>
          ))}
        </nav>
      )}
      {radar.load.status === 'ready' && expert && samples > 0 && (
        <p className="mt-4 text-[13px] text-muted" data-testid="radar-samples-left">
          {samples} {samples === 1 ? 'card still has' : 'cards still have'} sample numbers. Size each with Fit & Size, then set its score.
        </p>
      )}
    </PageHeader>
  );

  if (radar.load.status !== 'ready') {
    return (
      <div>
        {header}
        {radar.load.status === 'loading' ? (
          <p className="flex items-center gap-2 text-[14px] text-muted" role="status"><Loader2 size={16} className="animate-spin" /> Loading the Radar from FlightDeck’s server…</p>
        ) : (
          <EmptyState
            icon={<Radar size={22} />}
            title="The live Radar could not load"
            body={<span data-testid="radar-load-failed">{radar.load.reason} The walkthrough on sample data still works.</span>}
            action={<div className="flex flex-wrap justify-center gap-2"><Button variant="primary" icon={<RefreshCw size={15} />} onClick={radar.reload}>Try again</Button><UnderstandButton /></div>}
          />
        )}
      </div>
    );
  }

  const modals = (
    <>
      <ScoreModal idea={scoring} {...(sizing ? { sizing } : {})} onClose={() => setScoringId(null)} onSave={radar.score} />
      <DeleteCardModal idea={deleting} onClose={() => setDeleteId(null)} onDelete={radar.remove} />
      <CaseFileDrawer idea={caseIdea} {...(caseIdea && latest.get(caseIdea.id) ? { latestRunId: latest.get(caseIdea.id)?.id } : {})} onClose={() => setCaseId(null)} />
      <NewIdeaModal open={addingIdea} onClose={() => setAddingIdea(false)} onCreate={radar.create} />
      <AddSignalModal open={addingSignal} ideas={radar.ideas} onClose={() => setAddingSignal(false)} onAdd={radar.addSignal} />
    </>
  );

  if (!expert) {
    return (
      <div>
        {header}
        <SimpleRadar radar={radar} openScore={(i) => setScoringId(i.id)} openDelete={(i) => setDeleteId(i.id)} />
        {modals}
      </div>
    );
  }

  return (
    <div>
      {header}

      <Section title="Agents and project memory" subtitle="Who does what on a card, and which agents look up what TLE’s platform already has before they answer.">
        <AgentsPanel />
      </Section>

      <Section
        id="radar-live-automations"
        title="Radar automations"
        subtitle="Agents build new cards on their own: from outside signals, and from what project memory finds inside TLE’s apps. Test one, then switch it on or run it now. Every card it makes starts as spotted, for a person to check."
      >
        <AutomationsPanel
          view={radar.automations}
          error={radar.automationsError}
          retry={radar.reloadAutomations}
          busy={(id) => radar.busy.has(autoKey(id))}
          press={radar.pressAutomation}
          switchTo={radar.switchAutomation}
        />
      </Section>

      <Section id="radar-live-board" title="This month’s board" subtitle="The three best-ranked scored cards. Pick one to build it in two weeks; park one to keep it for next month.">
        <LiveBoard ranked={radar.ranked} board={radar.board} latest={latest} busy={radar.busy} handlers={handlers} move={radar.move} park={radar.park} />
      </Section>

      {blips.length > 0 && (
        <Section title="The radar" subtitle="Where each card came from, and how close it is to being built. Pick a dot to see it.">
          <RadarScope blips={blips} ranked={radar.ranked} signals={radar.signals} boardIds={boardIds} onOpen={jump.open} />
        </Section>
      )}

      <Section id="radar-live-cards" title="Every card" subtitle="Each card offers the agent jobs that fit its stage. Its newest answer shows on it; the rest are in its case file.">
        {radar.ideas.length === 0 ? (
          <EmptyState
            icon={<Plus size={22} />}
            title="No cards yet"
            body={<span data-testid="radar-no-cards">The live Radar starts empty: only real ideas go here. Add one yourself, or let a Radar automation build them from outside signals or from inside TLE. The sample cards are in “Understand this module”.</span>}
            action={<Button variant="primary" icon={<Plus size={15} />} onClick={() => setAddingIdea(true)}>Add the first card</Button>}
          />
        ) : (
          <Tabs className="mb-4" value={kind} onChange={setKind} tabs={KINDS.map((k) => ({ id: k, label: k === 'bet' ? KIND_LABEL.bet : `${KIND_LABEL[k]}s`, count: ofKind(k).length }))} />
        )}
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {ofKind(kind).map((item) => (
            <LiveIdeaCard
              key={item.idea.id}
              item={item}
              latest={latest.get(item.idea.id)}
              busy={radar.busy.has(item.idea.id)}
              handlers={handlers}
              anchorId={anchorOf(item.idea.id)}
              highlight={jump.flashId === item.idea.id}
            />
          ))}
        </div>
      </Section>

      <Section
        id="radar-live-signals"
        title="Outside signals"
        subtitle="Public news the agents read. The News Scout finds them in the news each morning (or now, with Find news); you can add one by hand too. The Card Builder turns new signals into cards."
        actions={
          <>
            <Button size="sm" icon={<Plus size={14} />} onClick={() => setAddingSignal(true)}>Add a signal</Button>
            <AutomationButton radar={radar} id="news_signals" test="Test: find news" run="Find news now" testId="radar-find-news" icon={<Newspaper size={14} />} />
            <AutomationButton radar={radar} id="outside_cards" test="Test: turn signals into cards" run="Turn new signals into cards" testId="radar-build-from-signals" primary icon={<Bot size={14} />} />
            <Button size="sm" icon={scanning ? <Loader2 size={14} className="animate-spin" /> : <Telescope size={14} />} disabled={scanning || openSignals === 0} title={openSignals === 0 ? 'Add a signal first: the scout reads only what is saved here.' : undefined} onClick={radar.scan} data-testid="radar-scan">
              {JOB_INFO.scan.label}
            </Button>
          </>
        }
      >
        {lastScan && <div className="mb-4" data-testid="radar-last-scan"><RunNote run={lastScan} /></div>}
        {radar.signals.length === 0 ? (
          <EmptyState
            icon={<Newspaper size={22} />}
            title="No outside signals yet"
            body={<span data-testid="radar-no-signals">Press Find news to let the News Scout read today’s public news for TLE (it runs each morning once switched on), or add a news item by hand with its link.</span>}
            action={<Button icon={<Newspaper size={15} />} onClick={() => setAddingSignal(true)}>Add a signal</Button>}
          />
        ) : (
          <SignalFeed signals={radar.signals} ideas={radar.ideas} onOpen={jump.open} />
        )}
      </Section>

      <Section id="radar-live-activity" title="Agent activity" subtitle="Every run, newest first. Each is also in its card’s case file.">
        <ActivityList runs={radar.runs} ideas={radar.ideas} />
      </Section>

      {modals}
    </div>
  );
}
