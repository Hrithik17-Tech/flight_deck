import { AlertTriangle, Bot, CheckCircle2, Clock, KeyRound, LogOut, PlugZap, Radio, UserRound } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { liveAvailable } from '../../live/client';
import { ago, type AgentState } from '../../live/mapping';
import { useLive } from '../../live/useLive';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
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

function SignIn() {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const signIn = useLive((s) => s.signIn);
  const error = useLive((s) => s.error);
  return (
    <Card className="mx-auto max-w-md">
      <div className="flex items-center gap-2 text-[12.5px] font-bold uppercase tracking-[0.08em] text-accent">
        <KeyRound size={14} /> Sign in to POA
      </div>
      <p className="mt-2 text-[14px] text-ink-2">
        Live shows real requests, so it uses your POA sign-in. Your code is checked by POA and kept in POA’s session
        cookie, never in FlightDeck.
      </p>
      <form
        className="mt-4 flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          await signIn(code.trim());
          setBusy(false);
        }}
      >
        <label className="sr-only" htmlFor="poa-code">Sign-in code</label>
        <input
          id="poa-code"
          type="password"
          autoComplete="current-password"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="Your POA sign-in code"
          className="h-10 min-w-0 flex-1 rounded-xl border border-line-2 bg-surface px-3 text-sm text-ink outline-none focus:border-accent"
        />
        <Button variant="primary" type="submit" disabled={busy || !code.trim()}>
          {busy ? 'Checking…' : 'Sign in'}
        </Button>
      </form>
      {error && <p className="mt-2 text-[13px] font-semibold text-bad-ink" role="alert">{error}</p>}
    </Card>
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
  const signOut = useLive((s) => s.signOut);
  const serverless = useLive((s) => s.me?.mode === 'serverless');
  return (
    <div className="mb-6 flex flex-wrap items-center gap-3 rounded-2xl border border-dashed border-line-2 bg-surface-2 px-4 py-2.5 text-[13px] text-ink-2">
      <Badge tone="good" icon={<Radio size={12} />}>Live</Badge>
      <span>
        Real data from POA{user ? <> · signed in as <b className="text-ink">{user}</b></> : null} · updated {ago(updatedAt) || 'now'}.
        {serverless ? ' Hosted POA: a request moves while its page is open.' : ''} Your decisions go straight to POA{user ? ' under your name' : ''}.
      </span>
      {user && (
        <button type="button" onClick={() => void signOut()} className="ml-auto flex items-center gap-1.5 rounded-md px-2 py-1 font-semibold text-muted hover:bg-surface-3 hover:text-ink">
          <LogOut size={13} /> Sign out
        </button>
      )}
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
