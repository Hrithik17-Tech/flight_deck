import { ArrowRight, RefreshCw, Send, UserRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../auth/useAuth';
import { poaUpdates, type PoaUpdate, type PoaWaitingItem } from '../../integrations/poaApi';
import { useActions } from '../../store/hooks';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Section } from '../../ui/Layout';
import { historyText, kindLabel, since } from './poaWords';
import { refreshPoaWaiting, usePoaWaiting } from './usePoaWaiting';

/**
 * "Waiting for you" from POA's real requests: each question or decision this person may answer, linked to its
 * request. Home shows the first few (and nothing when nothing waits); Approvals shows them all.
 */
export function PoaWaitingSection({ limit, quiet }: { limit?: number; quiet?: boolean }) {
  const { items, problem, at } = usePoaWaiting();
  const [refreshing, setRefreshing] = useState(false);
  if (items === null) {
    if (quiet) return null;
    return (
      <Card className="mb-6">
        <p className="text-[13.5px] text-[var(--muted)]">
          {problem ? `What requests wait on you for could not be checked just now: ${problem}` : 'Checking what requests wait on you for…'}
        </p>
      </Card>
    );
  }
  if (items.length === 0 && quiet) return null;
  const shown = limit ? items.slice(0, limit) : items;
  return (
    <Section
      title={
        <span className="inline-flex items-center gap-2">
          <Send size={18} className="text-accent" aria-hidden="true" />
          Requests to POA <span className="text-[14px] font-semibold text-muted">{items.length}</span>
        </span>
      }
      subtitle={items.length ? 'FlightDeck and the team’s agents wait on you for these. Open one to answer or decide.' : 'Nothing in the requests waits on you right now.'}
      actions={
        <Button
          variant="ghost"
          size="sm"
          icon={<RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />}
          disabled={refreshing}
          onClick={async () => {
            setRefreshing(true);
            await refreshPoaWaiting(true);
            setRefreshing(false);
          }}
        >
          {at ? `Checked ${since(at)}` : 'Check now'}
        </Button>
      }
    >
      {shown.length > 0 && (
        <ul className="grid gap-3 xl:grid-cols-2" data-testid="poa-waiting">
          {shown.map((i) => (
            <li key={`${i.requestId}:${i.id}`}>
              <WaitingCard item={i} />
            </li>
          ))}
        </ul>
      )}
      {limit !== undefined && items.length > limit && (
        <p className="mt-3 text-[13.5px] text-muted">
          And {items.length - limit} more.{' '}
          <Link to="/approvals" className="font-semibold text-accent hover:underline">See them all in Approvals</Link>
        </p>
      )}
    </Section>
  );
}

function WaitingCard({ item }: { item: PoaWaitingItem }) {
  return (
    <Link to={`/requests/${item.requestId}`} className="block h-full">
      <Card interactive className="h-full">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="person" icon={<UserRound size={11} />}>{kindLabel(item.kind)}</Badge>
          <span className="ml-auto font-mono text-[11px] text-[var(--muted)]">{item.requestId}</span>
        </div>
        <p className="mt-2 text-[15px] font-semibold leading-snug">{item.title}</p>
        {item.question && <p className="mt-1 line-clamp-2 text-[12.5px] text-[var(--muted)]">{item.question}</p>}
        <p className="mt-3 flex items-center gap-1 text-[12px] text-[var(--muted)]">
          Asked by {item.askedBy} <ArrowRight size={12} className="ml-auto text-[var(--accent)]" />
        </p>
      </Card>
    </Link>
  );
}

/** The announcement for things that started waiting since the last read, or none. */
export function newlyWaiting(before: ReadonlySet<string> | null, items: readonly PoaWaitingItem[]): { title: string; body: string } | null {
  if (!before) return null; // the first read: what already waited is shown by the badge and lists, not announced
  const fresh = items.filter((i) => !before.has(`${i.requestId}:${i.id}`));
  if (fresh.length === 0) return null;
  if (fresh.length === 1) {
    const i = fresh[0]!;
    return { title: `FlightDeck needs you: ${kindLabel(i.kind).toLowerCase()}`, body: `${i.title} (${i.requestId}). It is in Approvals.` };
  }
  return { title: `FlightDeck needs you on ${fresh.length} things`, body: 'They are in Approvals.' };
}

/** Once per sign-in session: what already waits on this person, so nobody misses it after signing in. */
export function alreadyWaiting(items: readonly PoaWaitingItem[]): { title: string; body: string } | null {
  if (items.length === 0) return null;
  if (items.length === 1) {
    const i = items[0]!;
    return { title: `Waiting for you: ${kindLabel(i.kind).toLowerCase()}`, body: `${i.title} (${i.requestId}), asked by ${i.askedBy}. It is in Approvals.` };
  }
  return { title: `${items.length} things in your requests wait for you`, body: 'They are in Approvals.' };
}

/** The announcement for what others and POA did to this person's own requests, or none. */
export function updatesNote(items: readonly PoaUpdate[]): { tone: 'good' | 'warn' | 'info'; title: string; body: string } | null {
  if (items.length === 0) return null;
  if (items.length === 1) {
    const u = items[0]!;
    const t = historyText(u);
    const tone = u.kind === 'cancelled' || u.decision === 'reject' || u.decision === 'changes' ? 'warn' : u.decision === 'approve' ? 'good' : 'info';
    return { tone, title: `Your request: ${t.title}`, body: `${u.title} (${u.requestId})${t.detail ? `. ${t.detail}` : ''}` };
  }
  const requests = new Set(items.map((u) => u.requestId)).size;
  return { tone: 'info', title: `${items.length} updates on ${requests === 1 ? 'your request' : `${requests} of your requests`}`, body: 'Open Requests to see where each one is and who it waits on.' };
}

const UPDATES_MS = 60_000;
const updatesKey = (userId: number) => `fd.poa.updatesSeen.${userId}`;
const announcedKey = (userId: number) => `fd.poa.waitingAnnounced.${userId}`;

/**
 * Mounted once in the shell, wherever the person is in FlightDeck:
 * - whoever has to act next is told when something starts waiting on them (a plan to approve, a question), and once
 *   per sign-in about what already waits;
 * - the person who asked is told when someone decides on their request (with the feedback), cancels it (with the
 *   reason) or POA moves it on. That read is FlightDeck's own records, no POA call.
 */
export function PoaWaitingNotifier() {
  const { items } = usePoaWaiting();
  const { toast } = useActions();
  const userId = useAuth((s) => s.user?.id ?? null);
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (items === null) {
      seen.current = null;
      return;
    }
    let note = newlyWaiting(seen.current, items);
    if (!seen.current && userId !== null && !sessionStorage.getItem(announcedKey(userId))) {
      note = alreadyWaiting(items);
      sessionStorage.setItem(announcedKey(userId), '1');
    }
    if (note) toast({ tone: 'info', ...note });
    seen.current = new Set(items.map((i) => `${i.requestId}:${i.id}`));
  }, [items, toast, userId]);

  useEffect(() => {
    if (userId === null) return undefined;
    let stopped = false;
    const look = async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const last = localStorage.getItem(updatesKey(userId)) ?? '';
      const r = await poaUpdates(last);
      if (stopped || !r.ok) return;
      const note = updatesNote(r.data.items);
      if (note) toast(note);
      localStorage.setItem(updatesKey(userId), r.data.at);
    };
    void look();
    const t = setInterval(() => void look(), UPDATES_MS);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [userId, toast]);
  return null;
}
