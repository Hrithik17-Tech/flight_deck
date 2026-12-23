import { Plane } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { ThemeEffect } from '../layout/Effects';
import { ChangePasswordDialog } from './ChangePasswordDialog';
import { LoginPage } from './LoginPage';
import { useAuth } from './useAuth';

const SLOW_MS = 4_000;

/** While a saved sign-in is checked with the server. */
function Checking() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setSlow(true), SLOW_MS);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 px-4 text-center" role="status">
      <div className="fd-backdrop" aria-hidden="true" />
      <ThemeEffect />
      <Plane size={28} className="-rotate-12 animate-pulse-soft text-[#f5b544]" aria-hidden="true" />
      <p className="text-[14px] font-semibold text-ink-2">Checking your sign-in…</p>
      {slow && <p className="max-w-sm text-[12.5px] text-muted">Waking FlightDeck’s server. On the free plan this can take up to a minute after a quiet spell.</p>}
    </div>
  );
}

/** Shows FlightDeck only to a signed-in account; everyone else gets the sign-in page. */
export function AuthGate({ children }: { children: ReactNode }) {
  const status = useAuth((s) => s.status);
  const mustChange = useAuth((s) => s.user?.mustChangePassword === true);
  const restore = useAuth((s) => s.actions.restore);
  useEffect(() => {
    void restore();
  }, [restore]);
  if (status === 'checking') return <Checking />;
  if (status === 'signedOut') return <LoginPage />;
  if (mustChange) {
    // A one-time password from the super admin: the server refuses everything else until it is replaced.
    return (
      <div className="min-h-screen">
        <div className="fd-backdrop" aria-hidden="true" />
        <ThemeEffect />
        <ChangePasswordDialog open required onClose={() => undefined} />
      </div>
    );
  }
  return <>{children}</>;
}
