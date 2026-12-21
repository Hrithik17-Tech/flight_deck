import { AlertTriangle, Bot, CheckCircle2, Clock, PlugZap, Radio, UserRound } from 'lucide-react';
import type { ReactNode } from 'react';
import { liveAvailable } from '../../live/client';
import { ago, type AgentState } from '../../live/mapping';
import { useLive } from '../../live/useLive';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/Layout';

/** Sign in, POA unreachable, or loading: what a Live screen shows before it has data. */
export function LiveGate({ children }: { children: ReactNode }) {
  const status = useLive((s) => s.status);
  if (!liveAvailable()) {
    return (
      <EmptyState
        icon={<PlugZap size={22} />}
        title="Live needs a server"
        body="This copy of FlightDeck was opened as a file, so it cannot reach POA. Open FlightDeck from POA’s address, or run the dev server."
      />
    );
  }
  if (status === 'signed-out') return <SignIn />;
  if (status === 'unreachable') return <Unreachable />;
  if (status !== 'ready') {
    return <EmptyState icon={<Radio size={22} className="animate-pulse-soft" />} title="Connecting to POA…" />;
  }
  return <>{children}</>;
}

/**
 * Never a POA code: a person signed in to FlightDeck is signed in to POA with that same sign-in (POA checks it with
 * FlightDeck's API). Only when that cannot work does this say why, with a retry.
 */
function SignIn() {
  const error = useLive((s) => s.error);
  const retry = useLive((s) => s.retryFlightDeck);
  const offered = useLive((s) => s.me?.flightdeck_login === true);
  return (
    <EmptyState
      icon={<AlertTriangle size={22} />}
      title="Could not sign you in to POA"
      body={
        offered
          ? `${error || 'POA did not accept your FlightDeck sign-in.'} If it keeps happening, sign out of FlightDeck and in again.`
          : 'This POA does not accept FlightDeck sign-ins yet: its administrator sets POA_FLIGHTDECK_API_URL to FlightDeck’s API address.'
      }
      action={offered ? <Button onClick={() => void retry()}>Try again</Button> : undefined}
    />
  );
}

function Unreachable() {
  const error = useLive((s) => s.error);
  const refresh = useLive((s) => s.refresh);
  return (
    <EmptyState
      icon={<AlertTriangle size={22} />}
      title="POA cannot be reached"
      body={`${error || 'No answer.'} FlightDeck tries again every 15 seconds.`}
      action={<Button onClick={() => void refresh()}>Try now</Button>}
    />
  );
}

/** “Connected to POA as kabir · updated just now · Sign out”. */
export function LiveStrip() {
  const user = useLive((s) => s.user);
  const updatedAt = useLive((s) => s.updatedAt);
  const serverless = useLive((s) => s.me?.mode === 'serverless');
  return (
    <div className="mb-6 flex flex-wrap items-center gap-3 rounded-2xl border border-dashed border-line-2 bg-surface-2 px-4 py-2.5 text-[13px] text-ink-2">
      <Badge tone="good" icon={<Radio size={12} />}>Live</Badge>
      <span>
        Real data from POA{user ? <> · signed in as <b className="text-ink">{user}</b></> : null} · updated {ago(updatedAt) || 'now'}.
        {serverless ? ' Hosted POA: a request moves while its page is open.' : ''} Your decisions go straight to POA{user ? ' under your name' : ''}.
      </span>
    </div>
  );
}

const STATE: Record<AgentState, { label: string; tone: 'good' | 'accent' | 'person' | 'bad' | 'neutral'; icon: ReactNode }> = {
  done: { label: 'Done', tone: 'good', icon: <CheckCircle2 size={12} /> },
  working: { label: 'Working', tone: 'accent', icon: <Bot size={12} /> },
  waiting: { label: 'Waiting for a person', tone: 'person', icon: <UserRound size={12} /> },
  problem: { label: 'Problem', tone: 'bad', icon: <AlertTriangle size={12} /> },
  later: { label: 'Later', tone: 'neutral', icon: <Clock size={12} /> },
};

export function AgentStatePill({ state }: { state: AgentState }) {
  const s = STATE[state];
  return <Badge tone={s.tone} icon={s.icon}>{s.label}</Badge>;
}

export function WhoIcon({ who }: { who: 'person' | 'agent' | 'none' }) {
  if (who === 'none') return <CheckCircle2 size={14} className="text-good" aria-hidden="true" />;
  const I = who === 'agent' ? Bot : UserRound;
  return (
    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md" style={{ background: `color-mix(in srgb, ${who === 'agent' ? 'var(--agent)' : 'var(--person)'} 18%, transparent)` }}>
      <I size={13} className={who === 'agent' ? 'text-agent' : 'text-person'} aria-hidden="true" />
    </span>
  );
}
