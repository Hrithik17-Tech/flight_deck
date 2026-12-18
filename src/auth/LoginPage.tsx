import { Eye, EyeOff, LogIn, Plane } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PLAYABLE } from '../data/people';
import { ROLES } from '../domain/roles';
import { ThemeEffect } from '../layout/Effects';
import { PersonAvatar } from '../ui/Avatar';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';
import { inputClass } from '../ui/Controls';
import { useAuth } from './useAuth';

/** After this long, a sign-in is probably waiting for Render's free plan to wake the server. */
const SLOW_MS = 5_000;

function useSlow(active: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!active) {
      setSlow(false);
      return undefined;
    }
    const t = window.setTimeout(() => setSlow(true), SLOW_MS);
    return () => window.clearTimeout(t);
  }, [active]);
  return slow;
}

/**
 * The sign-in page. Every seat has its own account; tapping a seat fills in its username.
 * The super admin account is not listed. Passwords are handed out by the super admin.
 */
export function LoginPage() {
  const busy = useAuth((s) => s.busy);
  const error = useAuth((s) => s.error);
  const signIn = useAuth((s) => s.actions.signIn);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const slow = useSlow(busy);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) return;
    void signIn(username, password).then((ok) => {
      if (!ok) setPassword('');
    });
  };

  const pickSeat = (id: string) => {
    setUsername(id);
    passwordRef.current?.focus();
  };

  return (
    <div className="min-h-screen">
      <div className="fd-backdrop" aria-hidden="true" />
      <ThemeEffect />
      <main className="mx-auto grid min-h-screen w-full max-w-325 items-center gap-10 px-4 py-10 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
        <section aria-labelledby="signin-title" className="rounded-3xl border border-line bg-surface p-6 shadow-pop sm:p-8">
          <div className="flex items-center gap-2.5">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[linear-gradient(140deg,#0b1626,#13304a)] shadow-card">
              <Plane size={18} className="-rotate-12 text-[#f5b544]" aria-hidden="true" />
            </span>
            <span className="leading-none">
              <span className="block font-display text-[20px] font-extrabold tracking-[-0.02em] text-ink">FlightDeck</span>
              <span className="block text-[11.5px] font-semibold text-muted">Agentic SDLC · TLE</span>
            </span>
          </div>
          <h1 id="signin-title" className="mt-7 font-display text-[28px] leading-tight font-extrabold tracking-[-0.02em] text-ink">Sign in</h1>
          <p className="mt-1 text-[14px] text-muted">Your account puts you in your seat. Your password comes from the FlightDeck super admin.</p>

          <form className="mt-6 space-y-4" onSubmit={submit} noValidate>
            <label className="block">
              <span className="mb-1 block text-[13px] font-semibold text-ink-2">Username</span>
              <input
                className={inputClass}
                name="username"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={username}
                maxLength={64}
                onChange={(e) => setUsername(e.target.value)}
                required
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] font-semibold text-ink-2">Password</span>
              <span className="relative block">
                <input
                  ref={passwordRef}
                  className={cn(inputClass, 'pr-11')}
                  name="password"
                  type={show ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  maxLength={256}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShow((v) => !v)}
                  className="absolute inset-y-0 right-1 my-auto flex h-8 w-9 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-ink"
                  aria-label={show ? 'Hide the password' : 'Show the password'}
                >
                  {show ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </span>
            </label>

            {error && (
              <p role="alert" className="rounded-xl border border-[color-mix(in_srgb,var(--bad)_35%,transparent)] bg-[color-mix(in_srgb,var(--bad)_8%,var(--surface))] px-3 py-2 text-[13px] font-semibold text-bad-ink">
                {error}
              </p>
            )}
            {busy && slow && (
              <p role="status" className="text-[12.5px] text-muted">
                Waking FlightDeck’s server. On the free plan this can take up to a minute after a quiet spell.
              </p>
            )}

            <Button type="submit" variant="primary" size="lg" className="w-full" disabled={busy || !username.trim() || !password} icon={<LogIn size={17} />}>
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
          </form>
        </section>

        <section aria-labelledby="seats-title">
          <div className="text-[12px] font-bold tracking-[0.12em] text-accent uppercase">One account per seat</div>
          <h2 id="seats-title" className="mt-1 font-display text-[clamp(22px,2.6vw,32px)] leading-[1.1] font-extrabold tracking-[-0.02em] text-ink">Find your seat</h2>
          <p className="mt-1 max-w-[60ch] text-[14px] text-muted">Tap your seat to fill in its username. Each seat sees what its lane needs and nothing it shouldn’t.</p>
          <ul className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {PLAYABLE.map((p) => (
              <li key={p.id} className="min-w-0">
                <button
                  type="button"
                  onClick={() => pickSeat(p.id)}
                  aria-pressed={username.trim().toLowerCase() === p.id}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded-xl border bg-surface px-2.5 py-2 text-left shadow-card transition-colors hover:border-accent',
                    username.trim().toLowerCase() === p.id ? 'border-accent ring-2 ring-[color-mix(in_srgb,var(--accent)_30%,transparent)]' : 'border-line',
                  )}
                >
                  <PersonAvatar id={p.id} size="sm" />
                  <span className="min-w-0 leading-tight">
                    <span className="block truncate text-[13px] font-bold text-ink">{p.name}</span>
                    <span className="block truncate text-[11.5px] text-muted">
                      {ROLES[p.role].label} · <span className="font-mono">{p.id}</span>
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-[12.5px] text-faint">Made-up people and demo data. Delulu Solutions · TLE AIdeathon 2026.</p>
        </section>
      </main>
    </div>
  );
}
