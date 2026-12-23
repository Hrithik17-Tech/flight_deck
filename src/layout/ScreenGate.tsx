import { ArrowLeft, Lock, RotateCcw, ShieldCheck } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useScreenRules, useSuperAdmin } from '../auth/useAuth';
import { PLAYABLE } from '../data/people';
import { ROLES } from '../domain/roles';
import { isSuperAdminPath, rolesForScreen, screenForPath, screenOpen, type ScreenAccess } from '../domain/screens';
import { useActions, useCanSwitchSeat, useMyName, usePersona } from '../store/hooks';
import { useStore } from '../store/useStore';
import { PersonAvatar } from '../ui/Avatar';
import { Button, LinkButton } from '../ui/Button';

/**
 * Shows the page only when it is open to this account: the super admin opens everything; super
 * admin screens are closed to everyone else; other screens follow the seat's permissions.
 */
export function ScreenGate({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const persona = usePersona();
  const perms = useStore((s) => s.sim.perms);
  const superAdmin = useSuperAdmin();
  const rules = useScreenRules();
  if (superAdmin) return <>{children}</>;
  if (isSuperAdminPath(pathname)) return <SuperAdminOnly />;
  const screen = screenForPath(pathname);
  if (!screen || screenOpen(perms, persona.role, screen, rules)) return <>{children}</>;
  if (rules[screen.id] === false) return <ClosedBySuperAdmin screen={screen} />;
  return <NotYourSeat screen={screen} />;
}

/** Moves focus to the heading whenever key changes, so screen readers announce why the page changed. */
function useFocusHeading(key: string) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [key]);
  return heading;
}

function SuperAdminOnly() {
  const heading = useFocusHeading('super-admin');
  return (
    <div className="mx-auto max-w-2xl py-8 text-center" data-testid="super-admin-only">
      <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-surface-2 text-muted ring-1 ring-line">
        <ShieldCheck size={24} aria-hidden="true" />
      </span>
      <h1 ref={heading} tabIndex={-1} className="mt-4 font-display text-[26px] font-extrabold tracking-[-0.02em] text-ink outline-none">Only the super admin can open this</h1>
      <p className="mt-2 text-[15px] text-ink-2">This screen belongs to the super admin account. FlightDeck’s server refuses its data to every other sign-in too.</p>
      <div className="mt-6">
        <LinkButton to="/" variant="ghost" icon={<ArrowLeft size={15} />}>
          Back to Home
        </LinkButton>
      </div>
    </div>
  );
}

/** The super admin closed this screen to the person or their role (Users & Access). */
function ClosedBySuperAdmin({ screen }: { screen: ScreenAccess }) {
  const heading = useFocusHeading(`closed:${screen.id}`);
  return (
    <div className="mx-auto max-w-2xl py-8 text-center" data-testid="screen-closed">
      <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-surface-2 text-muted ring-1 ring-line">
        <Lock size={24} aria-hidden="true" />
      </span>
      <h1 ref={heading} tabIndex={-1} className="mt-4 font-display text-[26px] font-extrabold tracking-[-0.02em] text-ink outline-none">{screen.label} is closed to you</h1>
      <p className="mt-2 text-[15px] text-ink-2">The super admin has not given you this screen. Ask them if you need it.</p>
      <div className="mt-6">
        <LinkButton to="/" variant="ghost" icon={<ArrowLeft size={15} />}>
          Back to Home
        </LinkButton>
      </div>
    </div>
  );
}

function NotYourSeat({ screen }: { screen: ScreenAccess }) {
  const persona = usePersona();
  const myName = useMyName();
  const perms = useStore((s) => s.sim.perms);
  const canSwitch = useCanSwitchSeat();
  const { setPersona, resetDemo } = useActions();
  const heading = useFocusHeading(`${screen.id}:${persona.id}`);
  const seats = rolesForScreen(perms, screen)
    .map((role) => PLAYABLE.find((p) => p.role === role))
    .filter((p): p is (typeof PLAYABLE)[number] => Boolean(p));

  return (
    <div className="mx-auto max-w-2xl py-8 text-center">
      <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-surface-2 text-muted ring-1 ring-line">
        <Lock size={24} aria-hidden="true" />
      </span>
      <h1 ref={heading} tabIndex={-1} className="mt-4 outline-none font-display text-[26px] font-extrabold tracking-[-0.02em] text-ink">{screen.label} isn’t on your seat</h1>
      <p className="mt-2 text-[15px] text-ink-2">
        You’re {myName}, {ROLES[persona.role].label.toLowerCase()}. {screen.why}
      </p>

      {seats.length === 0 && (
        <div className="mt-6">
          <p className="text-[14px] text-ink-2">No seat can open it with the current permissions.</p>
          <Button variant="primary" className="mt-3" icon={<RotateCcw size={15} />} onClick={resetDemo}>
            Reset the demo
          </Button>
        </div>
      )}
      {seats.length > 0 && (
        <div className="mt-6">
          <div className="text-[12px] font-bold uppercase tracking-widest text-faint">{canSwitch ? 'Switch seat to open it' : 'Who can open it'}</div>
          <ul className="mt-3 flex flex-wrap justify-center gap-2">
            {seats.map((p) => {
              const body = (
                <>
                  <PersonAvatar id={p.id} size="sm" />
                  <span className="leading-tight">
                    <span className="block text-[13px] font-bold text-ink">{p.name}</span>
                    <span className="block text-[11.5px] text-muted">{ROLES[p.role].label}</span>
                  </span>
                </>
              );
              return (
                <li key={p.id}>
                  {canSwitch ? (
                    <button
                      type="button"
                      onClick={() => setPersona(p.id)}
                      className="flex items-center gap-2 rounded-xl border border-line bg-surface py-1.5 pr-3 pl-1.5 text-left shadow-card hover:border-accent"
                    >
                      {body}
                    </button>
                  ) : (
                    <span className="flex items-center gap-2 rounded-xl border border-line bg-surface py-1.5 pr-3 pl-1.5 text-left shadow-card">{body}</span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="mt-6">
        <LinkButton to="/" variant="ghost" icon={<ArrowLeft size={15} />}>
          Back to Home
        </LinkButton>
      </div>
      <p className="mx-auto mt-6 max-w-lg text-[12.5px] text-faint">
        Your sign-in sets your seat. In the real build, roles come from the company directory and the server refuses this screen’s data too. Hiding a menu item is not the security.
      </p>
    </div>
  );
}
