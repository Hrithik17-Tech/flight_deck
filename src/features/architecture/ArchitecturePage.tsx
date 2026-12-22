import { ArrowRight, BookOpen, DraftingCompass, Loader2, Plus, RefreshCw, Unplug } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { archNewFor, archRunPath, ARCHITECTURE_NEW_PATH, needsArchitect, runBadge } from '../../domain/architecture';
import type { ArchList, ArchRunSummary } from '../../integrations/architectureApi';
import { listRuns } from '../../integrations/architectureApi';
import { useExpert } from '../../store/hooks';
import { useStore } from '../../store/useStore';
import { Badge } from '../../ui/Badge';
import { Button, LinkButton } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { EmptyState, PageHeader, Section } from '../../ui/Layout';
import { Stamp } from '../radar/live/RunNote';

type Load = { status: 'loading' } | { status: 'failed'; reason: string } | { status: 'ready'; list: ArchList };

/** Runs that wait for this person come first: questions to answer, then documents to decide on. */
function needsYou(r: ArchRunSummary, canDecide: boolean): boolean {
  return r.status === 'awaiting_input' || r.status === 'failed' || (canDecide && r.status === 'completed' && r.decision === null);
}

function RunCard({ run }: { run: ArchRunSummary }) {
  const badge = runBadge(run.status, run.decision);
  return (
    <Link to={archRunPath(run.id)} className="group block" data-testid="arch-run-card">
      <Card interactive className="h-full">
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          <Badge tone={badge.tone}>{badge.label}</Badge>
          {run.requestRef && <Badge>{run.requestRef}</Badge>}
          {run.docVersion > 0 && <Badge>v{run.docVersion}</Badge>}
        </div>
        <div className="font-display text-[16px] font-bold leading-snug text-ink">{run.title}</div>
        <div className="mt-1 flex items-center gap-1 text-[12.5px] text-muted">
          {run.startedBy.name} · <Stamp at={Date.parse(run.updatedAt)} />
          <ArrowRight size={13} className="ml-auto text-muted transition-transform group-hover:translate-x-0.5" />
        </div>
      </Card>
    </Link>
  );
}

/**
 * The Architecture Agent, live: the team's own agent, reached through FlightDeck's server. Requests
 * the pilot fence stopped ("Needs architect") wait here for a design; each run interviews a person,
 * writes the document, and waits for the tech lead's H2 decision.
 */
export function ArchitecturePage() {
  const expert = useExpert();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const requests = useStore((s) => s.sim.requests);

  const reload = useCallback(() => {
    setLoad({ status: 'loading' });
    void listRuns().then((r) => setLoad(r.ok ? { status: 'ready', list: r.data } : { status: 'failed', reason: r.message }));
  }, []);
  useEffect(reload, [reload]);

  const runs = load.status === 'ready' ? load.list.runs : [];
  const designed = useMemo(() => new Set(runs.map((r) => r.requestRef).filter(Boolean)), [runs]);
  const waiting = useMemo(() => requests.filter((r) => needsArchitect(r) && !designed.has(r.key)), [requests, designed]);
  const canStart = load.status === 'ready' && load.list.configured && load.list.startsLeftToday > 0;

  const header = (
    <PageHeader
      eyebrow="Architecture Agent · live"
      icon={<DraftingCompass size={14} />}
      title="Design before anyone builds"
      lede={
        expert
          ? 'The team’s Architecture Agent, reached through FlightDeck’s API. It digests the requirements, interviews you (recommended option first), reads back every decision, then writes a 19-section document that proves all 62 mandatory standards. The tech lead signs it off at H2.'
          : 'When a request needs something new (a new app, new tables), the Architecture Agent asks you a few questions, then writes the design. The tech lead decides if it goes ahead.'
      }
      actions={
        <>
          <LinkButton to="/crew/agents/architecture" icon={<BookOpen size={15} />}>About the agent</LinkButton>
          {canStart && <LinkButton to={ARCHITECTURE_NEW_PATH} variant="primary" icon={<Plus size={15} />} data-testid="arch-new">New design</LinkButton>}
          {expert && <Button variant="ghost" icon={<RefreshCw size={15} />} onClick={reload} aria-label="Reload">Reload</Button>}
        </>
      }
    />
  );

  if (load.status !== 'ready') {
    return (
      <div>
        {header}
        {load.status === 'loading' ? (
          <p className="flex items-center gap-2 text-[14px] text-muted" role="status"><Loader2 size={16} className="animate-spin" /> Loading designs from FlightDeck’s server…</p>
        ) : (
          <EmptyState icon={<DraftingCompass size={22} />} title="Designs could not load" body={<span data-testid="arch-load-failed">{load.reason}</span>} action={<Button variant="primary" icon={<RefreshCw size={15} />} onClick={reload}>Try again</Button>} />
        )}
      </div>
    );
  }

  const { list } = load;
  const mine = runs.filter((r) => needsYou(r, list.canDecide));
  const rest = runs.filter((r) => !needsYou(r, list.canDecide));

  return (
    <div>
      {header}

      {!list.configured && (
        <div className="mb-8">
          <EmptyState
            icon={<Unplug size={22} />}
            title="The Architecture Agent is not connected yet"
            body={
              <>
                <span data-testid="arch-not-configured" className="block">FlightDeck’s server needs ARCH_AGENT_URL and ARCH_AGENT_KEY (FlightDeck’s own client key on the agent). Designs already made still show below.</span>
                <span className="mt-2 block">Requests to POA reach the Architecture Agent through POA: its questions show on the request in Ask POA, for developers and tech leads to answer there.</span>
              </>
            }
            action={<LinkButton to="/poa" icon={<ArrowRight size={15} />}>Open Ask POA</LinkButton>}
          />
        </div>
      )}
      {list.configured && list.startsLeftToday === 0 && (
        <p className="mb-6 text-[13.5px] text-warn-ink" role="status">Today’s 20 designs are used up (each is a paid model run). New designs open again tomorrow.</p>
      )}

      {waiting.length > 0 && (
        <Section title="Waiting for a design" subtitle="Requests the pilot fence stopped: they need something new, so nothing is built until a design is signed off.">
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {waiting.map((r) => (
              <Card key={r.id} accent="var(--build)" data-testid="arch-waiting">
                <div className="mb-2 flex flex-wrap gap-1.5"><Badge>{r.key}</Badge><Badge tone="warn">Needs architect</Badge></div>
                <div className="font-display text-[16px] font-bold leading-snug text-ink">{r.title}</div>
                <p className="mt-1 text-[13px] text-muted">{r.summary}</p>
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                  <LinkButton size="sm" to={`/requests/${r.id}`}>Open the request</LinkButton>
                  {canStart && <LinkButton size="sm" variant="primary" to={archNewFor(r.id)} icon={<DraftingCompass size={14} />}>Design it</LinkButton>}
                </div>
              </Card>
            ))}
          </div>
        </Section>
      )}

      {mine.length > 0 && (
        <Section title="Needs you" subtitle={list.canDecide ? 'Questions to answer, and documents waiting for your sign-off.' : 'Questions the agent is waiting on.'}>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{mine.map((r) => <RunCard key={r.id} run={r} />)}</div>
        </Section>
      )}

      <Section title={mine.length > 0 ? 'Every other design' : 'Designs'} subtitle="Newest first. Each keeps its whole conversation and every version of its document.">
        {rest.length === 0 && mine.length === 0 ? (
          <EmptyState
            icon={<DraftingCompass size={22} />}
            title="No designs yet"
            body="Start one from a request marked Needs architect, or paste requirements of your own."
            {...(canStart ? { action: <LinkButton to={ARCHITECTURE_NEW_PATH} variant="primary" icon={<Plus size={15} />}>Start a design</LinkButton> } : {})}
          />
        ) : rest.length === 0 ? (
          <p className="text-[13.5px] text-muted">Nothing else yet.</p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{rest.map((r) => <RunCard key={r.id} run={r} />)}</div>
        )}
      </Section>
    </div>
  );
}
