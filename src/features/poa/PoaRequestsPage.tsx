import { ArrowRight, Plus, RefreshCw, Send, UserRound } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { listPoaRequests, poaMe, type PoaMe, type PoaRequest } from '../../integrations/poaApi';
import { useExpert } from '../../store/hooks';
import { Badge } from '../../ui/Badge';
import { Button, LinkButton } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { EmptyState, PageHeader, Section } from '../../ui/Layout';
import { HowItWorks } from './PoaTracking';
import { isOver, JOURNEY, journeyIndex, since, statusLabel, statusTone } from './poaWords';

/** Every request this person may see: their own, or everyone's for seats that see every request. */
export function PoaRequestsPage() {
  const expert = useExpert();
  const [me, setMe] = useState<PoaMe | null>(null);
  const [requests, setRequests] = useState<PoaRequest[] | null>(null);
  const [problem, setProblem] = useState('');

  const load = useCallback(async () => {
    const [m, l] = await Promise.all([poaMe(), listPoaRequests()]);
    if (m.ok) setMe(m.data);
    if (l.ok) {
      setRequests(l.data.requests);
      setProblem('');
    } else setProblem(l.message);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const waiting = (requests ?? []).filter((r) => r.needsPeople && !isOver(r.status));
  const rest = (requests ?? []).filter((r) => !waiting.includes(r));

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Requests"
        icon={<Send size={14} />}
        title="Ask FlightDeck, follow it to live"
        lede={
          expert
            ? 'FlightDeck’s server passes each request and decision, on your behalf, to its orchestrating agent in TLE’s Open WebUI (delulu-poa): questions, plan approval, then the team’s agents. FlightDeck’s rules decide who answers what.'
            : 'Say what you need. FlightDeck reads it, asks what it must know, plans it, and hands it to the team’s agents. You answer and approve here.'
        }
        actions={
          <div className="flex gap-2">
            <Button variant="ghost" icon={<RefreshCw size={15} />} onClick={() => void load()}>Refresh</Button>
            {me?.can.raise !== false && <LinkButton to="/requests/new" variant="primary" icon={<Plus size={15} />}>New request</LinkButton>}
          </div>
        }
      />

      <HowItWorks />

      {me && !me.connected && (
        <Card><p className="text-[13.5px]">Requests can’t be raised yet: FlightDeck’s server is not connected to its agents (it needs the Open WebUI key).</p></Card>
      )}
      {me && !me.can.raise && (
        <Card><p className="text-[13.5px] text-[var(--muted)]">Your seat follows requests but doesn’t raise them (it has no “Raise a request”).</p></Card>
      )}
      {problem && <Card><p className="text-[13.5px] text-[var(--bad,#dc2626)]" role="alert">{problem}</p></Card>}

      {requests === null && !problem && <Card><p className="text-[13.5px] text-[var(--muted)]">Loading requests…</p></Card>}

      {requests !== null && requests.length === 0 && (
        <EmptyState
          icon={<Send size={20} />}
          title={me?.can.seeAll ? 'No requests yet' : 'You haven’t asked FlightDeck for anything yet'}
          body="FlightDeck reads your request, asks what it needs, plans it, and the team’s agents do the work."
          action={me?.can.raise !== false ? <LinkButton to="/requests/new" variant="primary" icon={<Plus size={15} />}>New request</LinkButton> : undefined}
        />
      )}

      {waiting.length > 0 && (
        <Section title={`Waiting for people (${waiting.length})`} subtitle="Open one to see what FlightDeck waits for and who decides.">
          <div className="grid gap-3 md:grid-cols-2">{waiting.map((r) => <RequestCard key={r.requestId} r={r} />)}</div>
        </Section>
      )}
      {rest.length > 0 && (
        <Section title={me?.can.seeAll ? 'All requests' : 'Your requests'}>
          <div className="grid gap-3 md:grid-cols-2">{rest.map((r) => <RequestCard key={r.requestId} r={r} />)}</div>
        </Section>
      )}
    </div>
  );
}

function RequestCard({ r }: { r: PoaRequest }) {
  return (
    <Link to={`/requests/${r.requestId}`} className="block">
      <Card interactive className="h-full">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={statusTone(r.status)}>{statusLabel(r.status)}</Badge>
          {r.needsPeople && !isOver(r.status) && <Badge tone="person" icon={<UserRound size={11} />}>Needs people</Badge>}
          <span className="ml-auto font-mono text-[11px] text-[var(--muted)]">{r.requestId}</span>
        </div>
        <p className="mt-2 text-[15px] font-semibold leading-snug">{r.title}</p>
        {r.status !== 'CANCELLED' && r.status !== 'FAILED' && (
          <p className="mt-1 text-[12px] text-[var(--muted)]">Step {journeyIndex(r.status) + 1} of {JOURNEY.length} · {JOURNEY[journeyIndex(r.status)]!.label}</p>
        )}
        {r.summary && <p className="mt-1 line-clamp-2 text-[12.5px] text-[var(--muted)]">{r.summary}</p>}
        <p className="mt-3 flex items-center gap-1 text-[12px] text-[var(--muted)]">
          Asked by {r.askedByName} · {since(r.createdAt)} <ArrowRight size={12} className="ml-auto text-[var(--accent)]" />
        </p>
      </Card>
    </Link>
  );
}
