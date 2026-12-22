import { ArrowRight, PenLine, Send, UserRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuthUser } from '../../auth/useAuth';
import { fmtDay, istParts } from '../../domain/time';
import { listPoaRequests, poaMe, type PoaRequest } from '../../integrations/poaApi';
import { useNow } from '../../store/hooks';
import { Badge } from '../../ui/Badge';
import { LinkButton } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { EmptyState, Section } from '../../ui/Layout';
import { PoaWaitingSection } from '../poa/PoaWaiting';
import { isOver, since, statusLabel, statusTone } from '../poa/poaWords';
import { usePoaWaitingCount } from '../poa/usePoaWaiting';
import { greetingFor } from './homeHooks';

/**
 * Home, from real data only: what POA's requests wait on this person for, and the requests they can see, as
 * FlightDeck's server holds them (its database, kept up to date from POA). No made-up numbers.
 */
export function LiveHome() {
  const user = useAuthUser();
  const now = useNow();
  const waiting = usePoaWaitingCount();
  const [requests, setRequests] = useState<PoaRequest[] | null>(null);
  const [problem, setProblem] = useState('');
  const [canRaise, setCanRaise] = useState(true);

  useEffect(() => {
    let live = true;
    void Promise.all([listPoaRequests(), poaMe()]).then(([l, m]) => {
      if (!live) return;
      if (l.ok) setRequests(l.data.requests);
      else setProblem(l.message);
      if (m.ok) setCanRaise(m.data.can.raise);
    });
    return () => {
      live = false;
    };
  }, []);

  const first = (user?.displayName ?? '').split(' ')[0];
  const open = (requests ?? []).filter((r) => !isOver(r.status));
  return (
    <div className="space-y-5">
      <header>
        <div className="text-[12px] font-bold tracking-[0.12em] text-accent uppercase">
          {greetingFor(istParts(now).hour)} · {fmtDay(now)}
        </div>
        <h1 className="mt-1 font-display text-[clamp(30px,4vw,44px)] leading-[1.05] font-extrabold tracking-[-0.02em] text-ink">
          Welcome back{first ? <>, <span className="text-accent">{first}</span></> : null}
        </h1>
        <p className="mt-2 text-[16px] text-muted">
          {waiting === 0 ? 'Nothing waits on you right now.' : `${waiting === 1 ? 'One thing waits' : `${waiting} things wait`} on you.`}{' '}
          {open.length > 0 && `${open.length} request${open.length === 1 ? ' is' : 's are'} on the way.`}
        </p>
      </header>

      <PoaWaitingSection limit={4} />

      <Section
        title="Requests"
        subtitle="Newest first, as FlightDeck’s server last saw them in POA."
        actions={canRaise ? <LinkButton to="/requests/new" variant="primary" icon={<PenLine size={15} />}>New request</LinkButton> : undefined}
      >
        {problem && <Card><p className="text-[13.5px] text-[var(--bad,#dc2626)]" role="alert">{problem}</p></Card>}
        {requests === null && !problem && <Card><p className="text-[13.5px] text-[var(--muted)]">Loading requests…</p></Card>}
        {requests !== null && requests.length === 0 && (
          <EmptyState icon={<Send size={20} />} title="No requests yet" body="Ask POA for something: it reads it, asks what it needs, and the team’s agents do the work." />
        )}
        {requests !== null && requests.length > 0 && (
          <ul className="grid gap-3 md:grid-cols-2">
            {requests.slice(0, 6).map((r) => (
              <li key={r.requestId}>
                <Link to={`/requests/${r.requestId}`} className="block h-full">
                  <Card interactive className="h-full">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={statusTone(r.status)}>{statusLabel(r.status)}</Badge>
                      {r.needsPeople && !isOver(r.status) && <Badge tone="person" icon={<UserRound size={11} />}>Needs people</Badge>}
                      <span className="ml-auto font-mono text-[11px] text-[var(--muted)]">{r.requestId}</span>
                    </div>
                    <p className="mt-2 text-[15px] font-semibold leading-snug">{r.title}</p>
                    <p className="mt-3 flex items-center gap-1 text-[12px] text-[var(--muted)]">
                      Asked by {r.askedByName} · {since(r.createdAt)} <ArrowRight size={12} className="ml-auto text-[var(--accent)]" />
                    </p>
                  </Card>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {requests !== null && requests.length > 6 && (
          <p className="mt-3 text-[13.5px] text-muted"><Link to="/requests" className="font-semibold text-accent hover:underline">See all {requests.length} requests</Link></p>
        )}
      </Section>
    </div>
  );
}
