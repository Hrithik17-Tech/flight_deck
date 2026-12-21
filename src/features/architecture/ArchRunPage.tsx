import { AlertTriangle, ArrowLeft, Bot, DraftingCompass, ExternalLink, Loader2, RefreshCw, RotateCcw } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { ARCHITECTURE_PATH, phaseOf, runBadge, STATUS_WORDS } from '../../domain/architecture';
import type { ArchRunView } from '../../integrations/architectureApi';
import { useExpert } from '../../store/hooks';
import { useStore } from '../../store/useStore';
import { Badge } from '../../ui/Badge';
import { Button, LinkButton } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { EmptyState, PageHeader, Section } from '../../ui/Layout';
import { Stamp } from '../radar/live/RunNote';
import { Conversation, latestAgentText } from './Conversation';
import { DecisionPanel, DocumentPanel } from './DocumentPanel';
import { Markdown } from './Markdown';
import { PhaseTrack, QuestionRound } from './QuestionRound';
import { useArchRun, type ArchRunHandle } from './useArchRun';

function BackLink() {
  return (
    <Link to={ARCHITECTURE_PATH} className="mb-3 inline-flex items-center gap-1.5 text-[13px] font-semibold text-muted hover:text-ink">
      <ArrowLeft size={14} /> Architecture
    </Link>
  );
}

/** What the agent is doing now, when it is not waiting for anyone: working, or stopped. */
function StatusBanner({ view, handle }: { view: ArchRunView; handle: ArchRunHandle }) {
  const { status, error } = view.run;
  if (status === 'starting' || status === 'working') {
    return (
      <Card className="flex items-center gap-3" data-testid="arch-working">
        <Loader2 size={20} className="shrink-0 animate-spin text-accent" aria-hidden="true" />
        <p className="text-[14px] text-ink-2" role="status">{STATUS_WORDS[status].plain}</p>
      </Card>
    );
  }
  if (status === 'failed') {
    return (
      <Card accent="var(--bad)" className="flex flex-wrap items-center gap-3" data-testid="arch-failed">
        <AlertTriangle size={20} className="shrink-0 text-bad" aria-hidden="true" />
        <p className="min-w-0 flex-1 text-[14px] text-ink-2">
          {STATUS_WORDS.failed.plain}
          {error && <span className="mt-0.5 block text-[12.5px] text-muted">{error}</span>}
        </p>
        <Button variant="primary" icon={<RotateCcw size={15} />} disabled={!view.can.retry || handle.sending} onClick={() => void handle.retry()} data-testid="arch-retry">
          Try again
        </Button>
      </Card>
    );
  }
  return null;
}

function UnderTheHood({ view }: { view: ArchRunView }) {
  const u = view.session?.usage;
  return (
    <Card className="text-[12.5px] text-muted" data-testid="arch-hood">
      <div className="mb-1 font-bold uppercase tracking-[0.08em] text-ink-2">Under the hood</div>
      <ul className="space-y-0.5 font-mono">
        <li>run {view.run.id} · agent request FD-{view.run.id} · task {view.run.requestRef ?? `FD-${view.run.id}`}</li>
        <li>status {view.run.status} · agent {view.session?.status ?? 'not started'} · document v{view.run.docVersion}</li>
        {u && <li>tokens in {u.inputTokens.toLocaleString('en-IN')} · out {u.outputTokens.toLocaleString('en-IN')}{u.costUsd !== undefined ? ` · $${u.costUsd.toFixed(2)}` : ''}</li>}
        <li>POST /api/tdrf/request → GET /api/session/:id, relayed by FlightDeck’s API with its own client key</li>
      </ul>
    </Card>
  );
}

/**
 * One design run with the live Architecture Agent: its phase, the question round it waits on, the
 * document it wrote and the tech lead's H2 decision. The page updates on its own while the agent works.
 */
export function ArchRunPage() {
  const { id = '' } = useParams();
  const handle = useArchRun(id);
  const expert = useExpert();
  const load = handle.load;
  const request = useStore((s) => (load.status === 'ready' && load.view.run.requestRef ? s.sim.requests.find((r) => r.key === load.view.run.requestRef) : undefined));

  if (load.status !== 'ready') {
    return (
      <div>
        <BackLink />
        {load.status === 'loading' ? (
          <p className="flex items-center gap-2 text-[14px] text-muted" role="status"><Loader2 size={16} className="animate-spin" /> Loading the design from FlightDeck’s server…</p>
        ) : (
          <EmptyState icon={<DraftingCompass size={22} />} title="This design could not load" body={load.reason} action={<Button variant="primary" icon={<RefreshCw size={15} />} onClick={handle.reload}>Try again</Button>} />
        )}
      </div>
    );
  }

  const { view } = load;
  const { run, session, can } = view;
  const badge = runBadge(run.status, run.decision);
  const phase = phaseOf(run.status, session);
  const round = session?.openRound;
  const said = session && round ? latestAgentText(session.events) : null;
  const roundKey = `${session?.events.filter((e) => e.type === 'questions').length ?? 0}`;

  return (
    <div>
      <BackLink />
      <PageHeader
        eyebrow="Architecture Agent · live"
        icon={<DraftingCompass size={14} />}
        title={run.title}
        lede={
          <>
            {run.requestRef ? `For ${run.requestRef}. ` : ''}Started by {run.startedBy.name}, <Stamp at={Date.parse(run.createdAt)} />. {expert ? '' : badge.plain}
          </>
        }
        actions={
          <>
            {request && <LinkButton to={`/requests/${request.id}`} icon={<ExternalLink size={15} />}>Open {request.key}</LinkButton>}
            <Button variant="ghost" icon={<RefreshCw size={15} />} onClick={handle.reload} aria-label="Reload the run">Reload</Button>
          </>
        }
      >
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Badge tone={badge.tone} data-testid="arch-status">{badge.label}</Badge>
          {run.docVersion > 0 && <Badge>Document v{run.docVersion}</Badge>}
        </div>
      </PageHeader>

      <div className="mb-6"><PhaseTrack phase={phase} /></div>

      <div className="space-y-4">
        <StatusBanner view={view} handle={handle} />
        {view.sessionProblem && (
          <p className="flex items-center gap-2 text-[13px] text-warn-ink" role="status"><AlertTriangle size={15} /> {view.sessionProblem}</p>
        )}

        {said && (
          <Card data-testid="arch-agent-says">
            <div className="mb-1 flex items-center gap-2 text-[12px] font-bold uppercase tracking-[0.08em] text-muted"><Bot size={14} /> The agent says</div>
            <Markdown text={said} />
          </Card>
        )}

        {round && <QuestionRound round={round} roundKey={roundKey} disabled={!can.answer} sending={handle.sending} onSend={handle.answer} />}

        {session?.document && (
          <>
            <DecisionPanel
              {...(session.approval ? { approval: session.approval } : {})}
              docVersion={session.document.version}
              canDecide={can.decide}
              {...(can.decideWhy ? { why: can.decideWhy } : {})}
              canRevise={can.revise}
              sending={handle.sending}
              onDecide={handle.decide}
              onRevise={handle.revise}
            />
            <DocumentPanel doc={session.document} />
          </>
        )}
      </div>

      <Section className="mt-8" title="The whole conversation" subtitle="Everything the agent said and asked, and what people answered and decided." detail>
        <Card><Conversation events={session?.events ?? []} /></Card>
      </Section>

      {expert && <UnderTheHood view={view} />}
    </div>
  );
}
