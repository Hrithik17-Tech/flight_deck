import { Check, Copy, KeyRound, Loader2, LockKeyhole, RefreshCw, Search, ShieldCheck, SlidersHorizontal, UserCheck, UserMinus, UserPlus, Users } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PLAYABLE } from '../../data/people';
import { ROLE_ORDER, ROLES } from '../../domain/roles';
import type { Role } from '../../domain/types';
import {
  loadAccess, removeSignIn, resetPassword, setActive, setRole, setScreenRule,
  type AccessEntry, type AccessRules, type AccessView, type PersonAnswer,
} from '../../integrations/accessApi';
import type { ApiResult } from '../../integrations/api';
import { useActions } from '../../store/hooks';
import { useStore } from '../../store/useStore';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { inputClass, Segmented, Tabs, Toggle } from '../../ui/Controls';
import { EmptyState, PageHeader, Section } from '../../ui/Layout';
import { Drawer, Modal } from '../../ui/Modal';
import { forPerson, forRole, GIVEABLE_SCREENS, matches, openCount, roleRuleFor, type PeopleFilter } from './accessRules';

type Load = { status: 'loading' } | { status: 'ready'; view: AccessView } | { status: 'failed'; reason: string };
type Tab = 'people' | 'screens';
type Ask =
  | { kind: 'give'; person: AccessEntry }
  | { kind: 'role'; person: AccessEntry }
  | { kind: 'reset'; person: AccessEntry }
  | { kind: 'remove'; person: AccessEntry }
  | { kind: 'password'; person: AccessEntry; password: string; why: 'new' | 'reset' };

const PAGE = 60;
const GRANTABLE: Role[] = ROLE_ORDER;
const roleLabel = (r: string | null) => (r && r in ROLES ? ROLES[r as Role].label : r === 'super_admin' ? 'Super admin' : '—');
const seatName = (r: Role) => PLAYABLE.find((p) => p.role === r)?.name ?? r;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'Never');

const KIND: Record<AccessEntry['kind'], { label: string; tone: 'accent' | 'person' | 'neutral' }> = {
  super_admin: { label: 'Super admin', tone: 'accent' },
  seat: { label: 'Seat account', tone: 'person' },
  employee: { label: 'Employee', tone: 'neutral' },
};

function signInBadge(p: AccessEntry) {
  if (!p.hasSignIn) return <Badge tone="neutral">No sign-in</Badge>;
  if (!p.active) return <Badge tone="bad">Switched off</Badge>;
  if (p.locked) return <Badge tone="warn">Locked for now</Badge>;
  if (p.mustChangePassword) return <Badge tone="warn">Waiting for first sign-in</Badge>;
  return <Badge tone="good">Can sign in</Badge>;
}

/**
 * Users & Access (super admin only): everyone in FlightDeck's users table, the 12 seat accounts and TLE's employees
 * from ZingHR. The super admin gives sign-in and roles, switches sign-in off, resets passwords, and decides which
 * screens each role, and each person, sees. One-time passwords are shown here once; nothing is e-mailed.
 */
export function AccessPage() {
  const { toast } = useActions();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [tab, setTab] = useState<Tab>('people');
  const [ask, setAsk] = useState<Ask | null>(null);
  const [screensFor, setScreensFor] = useState<AccessEntry | null>(null);
  const alive = useRef(true);

  const reload = useCallback(() => {
    void loadAccess().then((r) => {
      if (alive.current) setLoad(r.ok ? { status: 'ready', view: r.data } : { status: 'failed', reason: r.message });
    });
  }, []);

  useEffect(() => {
    alive.current = true;
    reload();
    return () => {
      alive.current = false;
    };
  }, [reload]);

  /** One person changed: replace their row in place. */
  const putPerson = (p: AccessEntry) =>
    setLoad((l) => (l.status === 'ready' ? { ...l, view: { ...l.view, people: l.view.people.map((x) => (x.id === p.id ? p : x)) } } : l));
  const putRules = (rules: AccessRules) => setLoad((l) => (l.status === 'ready' ? { ...l, view: { ...l.view, rules } } : l));

  /** Runs a change, shows its result, and says why if it was refused. */
  const change = async (r: Promise<ApiResult<PersonAnswer>>, done: string): Promise<PersonAnswer | null> => {
    const a = await r;
    if (!alive.current) return null;
    if (!a.ok) {
      toast({ tone: 'warn', title: 'Not changed', body: a.message });
      return null;
    }
    putPerson(a.data.person);
    toast({ tone: 'good', title: done });
    return a.data;
  };

  const header = (
    <PageHeader
      eyebrow="Super admin · access"
      icon={<ShieldCheck size={14} />}
      title="Users & Access"
      lede="Who can sign in to FlightDeck, with which role, and which screens they see. Give an employee from ZingHR sign-in with a role; they get a one-time password, shown here once, and choose their own at first sign-in. Nothing is e-mailed."
      actions={<Button variant="ghost" icon={<RefreshCw size={15} />} onClick={reload}>Refresh</Button>}
    />
  );

  if (load.status !== 'ready') {
    return (
      <div>
        {header}
        {load.status === 'loading' ? (
          <p className="flex items-center gap-2 text-[14px] text-muted" role="status"><Loader2 size={16} className="animate-spin" /> Loading…</p>
        ) : (
          <EmptyState title="Users & Access could not load" body={<span data-testid="access-load-failed">{load.reason}</span>} action={<Button variant="primary" icon={<RefreshCw size={15} />} onClick={reload}>Try again</Button>} />
        )}
      </div>
    );
  }

  const { view } = load;
  const signIn = view.people.filter((p) => p.canSignIn).length;
  return (
    <div>
      {header}
      <Tabs<Tab>
        className="mb-5"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'people', label: <span className="inline-flex items-center gap-1.5"><Users size={15} /> People and sign-in</span>, count: signIn },
          { id: 'screens', label: <span className="inline-flex items-center gap-1.5"><SlidersHorizontal size={15} /> Screens by role</span> },
        ]}
      />
      {tab === 'people' ? (
        <PeopleTab view={view} onAsk={setAsk} onScreens={setScreensFor} onToggle={(p, on) => void change(setActive(p.id, on), on ? `${p.displayName} can sign in again` : `${p.displayName} is switched off and signed out`)} />
      ) : (
        <RoleScreens view={view} onRules={putRules} />
      )}

      {ask?.kind === 'give' || ask?.kind === 'role' ? (
        <RoleModal
          ask={ask}
          onClose={() => setAsk(null)}
          onPick={async (role) => {
            const a = await change(setRole(ask.person.id, role), ask.kind === 'give' ? `${ask.person.displayName} can sign in as ${roleLabel(role)}` : `${ask.person.displayName} is now ${roleLabel(role)}`);
            if (!a) return;
            setAsk(a.oneTimePassword ? { kind: 'password', person: a.person, password: a.oneTimePassword, why: 'new' } : null);
          }}
        />
      ) : null}
      {ask?.kind === 'reset' && (
        <ConfirmModal
          title={`Reset ${ask.person.displayName}’s password?`}
          body="They are signed out everywhere now, and get a one-time password, shown to you once. At their next sign-in they must choose their own."
          confirm="Reset password"
          onClose={() => setAsk(null)}
          onConfirm={async () => {
            const a = await change(resetPassword(ask.person.id), 'Password reset');
            setAsk(a?.oneTimePassword ? { kind: 'password', person: a.person, password: a.oneTimePassword, why: 'reset' } : null);
          }}
        />
      )}
      {ask?.kind === 'remove' && (
        <ConfirmModal
          title={`Take ${ask.person.displayName}’s sign-in away?`}
          body="Their role, password and own screen settings are removed, and they are signed out now. They stay in the list as an employee from ZingHR; you can give them sign-in again later."
          confirm="Remove sign-in"
          danger
          onClose={() => setAsk(null)}
          onConfirm={async () => {
            await change(removeSignIn(ask.person.id), `${ask.person.displayName} can no longer sign in`);
            setAsk(null);
          }}
        />
      )}
      {ask?.kind === 'password' && <PasswordModal person={ask.person} password={ask.password} why={ask.why} onClose={() => setAsk(null)} />}
      {screensFor && (
        <PersonScreens
          person={view.people.find((p) => p.id === screensFor.id) ?? screensFor}
          rules={view.rules}
          onRules={putRules}
          onClose={() => setScreensFor(null)}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- people

function PeopleTab({ view, onAsk, onScreens, onToggle }: {
  view: AccessView;
  onAsk: (a: Ask) => void;
  onScreens: (p: AccessEntry) => void;
  onToggle: (p: AccessEntry, on: boolean) => void;
}) {
  const perms = useStore((s) => s.sim.perms);
  const [filter, setFilter] = useState<PeopleFilter>('all');
  const [query, setQuery] = useState('');
  const [shownMax, setShownMax] = useState(PAGE);
  const shown = useMemo(() => view.people.filter((p) => matches(p, filter, query)), [view.people, filter, query]);
  const count = (f: PeopleFilter) => view.people.filter((p) => matches(p, f, '')).length;

  return (
    <Section title={`${view.people.length} people`} subtitle="Seat accounts and employees from ZingHR. Switch sign-in off to sign someone out at once.">
      <Card>
        <div className="flex flex-wrap items-center gap-3">
          <Segmented<PeopleFilter>
            label="Show"
            size="sm"
            value={filter}
            onChange={(f) => {
              setFilter(f);
              setShownMax(PAGE);
            }}
            options={[
              { value: 'all', label: `Everyone ${view.people.length}` },
              { value: 'signIn', label: `Can sign in ${count('signIn')}` },
              { value: 'off', label: `Switched off ${count('off')}` },
              { value: 'none', label: `No sign-in ${count('none')}` },
            ]}
          />
          <label className="relative min-w-60 flex-1">
            <span className="sr-only">Search people</span>
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" aria-hidden="true" />
            <input
              className={`${inputClass} pl-9`}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setShownMax(PAGE);
              }}
              placeholder="Name, code, email, department, role"
              data-testid="access-search"
            />
          </label>
        </div>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[980px] text-left text-[13.5px]">
            <thead className="text-[12px] font-semibold uppercase tracking-wide text-muted">
              <tr>
                <th className="pb-2 pr-3">Person</th>
                <th className="pb-2 pr-3">Kind</th>
                <th className="pb-2 pr-3">Role</th>
                <th className="pb-2 pr-3">Sign-in</th>
                <th className="pb-2 pr-3">Screens</th>
                <th className="pb-2 pr-3">Last sign-in</th>
                <th className="pb-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {shown.slice(0, shownMax).map((p) => (
                <tr key={p.id} className="border-t border-line align-middle" data-testid="access-row" data-username={p.username}>
                  <td className="py-2.5 pr-3">
                    <div className="font-semibold text-ink">{p.displayName}</div>
                    <div className="text-[12px] text-muted">
                      {p.username}
                      {p.employeeCode && p.employeeCode.toLowerCase() !== p.username ? ` · ${p.employeeCode}` : ''}
                      {p.designation ? ` · ${p.designation}` : ''}
                      {p.department ? `, ${p.department}` : ''}
                    </div>
                  </td>
                  <td className="py-2.5 pr-3">
                    <Badge tone={KIND[p.kind].tone}>{KIND[p.kind].label}</Badge>
                    {p.kind === 'employee' && p.employmentStatus && p.employmentStatus !== 'Active' && <div className="mt-1 text-[11.5px] text-warn-ink">{p.employmentStatus} in ZingHR</div>}
                  </td>
                  <td className="py-2.5 pr-3 text-ink-2">
                    {roleLabel(p.role)}
                    {p.role && p.role !== 'super_admin' && <div className="text-[11.5px] text-muted">{seatName(p.role as Role)}’s seat</div>}
                  </td>
                  <td className="py-2.5 pr-3">
                    <div className="flex items-center gap-2">
                      {p.hasSignIn && p.kind !== 'super_admin' && (
                        <Toggle size="sm" tone="good" checked={p.active} label={`Sign-in for ${p.displayName}`} onChange={(on) => onToggle(p, on)} />
                      )}
                      {signInBadge(p)}
                    </div>
                  </td>
                  <td className="py-2.5 pr-3 text-ink-2">
                    {p.kind === 'super_admin' ? 'Every screen' : p.hasSignIn ? `${openCount(perms, view.rules, p)} of ${GIVEABLE_SCREENS.length}` : '—'}
                  </td>
                  <td className="py-2.5 pr-3 text-[12.5px] text-ink-2">{p.hasSignIn ? when(p.lastLoginAt) : '—'}</td>
                  <td className="py-2.5 text-right">
                    <RowActions p={p} onAsk={onAsk} onScreens={onScreens} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {shown.length === 0 && <p className="py-4 text-[13.5px] text-muted">Nobody matches.</p>}
          {shown.length > shownMax && (
            <div className="pt-3 text-center">
              <Button variant="ghost" onClick={() => setShownMax((n) => n + PAGE * 3)}>Show more ({shown.length - shownMax} left)</Button>
            </div>
          )}
        </div>
      </Card>
    </Section>
  );
}

function RowActions({ p, onAsk, onScreens }: { p: AccessEntry; onAsk: (a: Ask) => void; onScreens: (p: AccessEntry) => void }) {
  if (p.kind === 'super_admin') return <span className="text-[12px] text-muted">Your own account</span>;
  if (!p.hasSignIn) {
    if (p.employmentStatus !== 'Active') return <span className="text-[12px] text-muted">Not Active in ZingHR</span>;
    return <Button size="sm" variant="primary" icon={<UserPlus size={14} />} onClick={() => onAsk({ kind: 'give', person: p })} data-testid="give-sign-in">Give sign-in</Button>;
  }
  return (
    <div className="inline-flex flex-wrap justify-end gap-1.5">
      <Button size="sm" variant="secondary" icon={<UserCheck size={14} />} onClick={() => onAsk({ kind: 'role', person: p })}>Role</Button>
      <Button size="sm" variant="secondary" icon={<SlidersHorizontal size={14} />} onClick={() => onScreens(p)} data-testid="person-screens">Screens</Button>
      <Button size="sm" variant="ghost" icon={<KeyRound size={14} />} onClick={() => onAsk({ kind: 'reset', person: p })}>Reset password</Button>
      {p.kind === 'employee' && <Button size="sm" variant="ghost" icon={<UserMinus size={14} />} onClick={() => onAsk({ kind: 'remove', person: p })}>Remove</Button>}
    </div>
  );
}

function RoleModal({ ask, onClose, onPick }: { ask: { kind: 'give' | 'role'; person: AccessEntry }; onClose: () => void; onPick: (role: Role) => Promise<void> }) {
  const [role, setRoleState] = useState<Role>((ask.person.role as Role | null) && ask.person.role !== 'super_admin' ? (ask.person.role as Role) : 'requester');
  const [busy, setBusy] = useState(false);
  const give = ask.kind === 'give';
  return (
    <Modal
      open
      onClose={onClose}
      size="md"
      icon={give ? <UserPlus size={18} className="text-accent" /> : <UserCheck size={18} className="text-accent" />}
      title={give ? `Give ${ask.person.displayName} sign-in` : `Change ${ask.person.displayName}’s role`}
      subtitle={give
        ? `They sign in as ${ask.person.username}. You get a one-time password to give them yourself; nothing is e-mailed. They choose their own at first sign-in.`
        : 'They keep their password and are signed out now, so FlightDeck picks up the new role at their next sign-in.'}
    >
      <fieldset>
        <legend className="mb-2 text-[13px] font-semibold text-ink">Role</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {GRANTABLE.map((r) => (
            <label key={r} className={`flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2 ${role === r ? 'border-accent bg-surface-2' : 'border-line'}`}>
              <input type="radio" name="role" className="mt-1" checked={role === r} onChange={() => setRoleState(r)} />
              <span className="leading-tight">
                <span className="block text-[13.5px] font-semibold text-ink">{ROLES[r].label}</span>
                <span className="block text-[12px] text-muted">{ROLES[r].does}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <p className="mt-3 text-[12.5px] text-muted">They sit in {seatName(role)}’s seat in FlightDeck, shown with their own name. Their screens follow the role; change them per person under Screens.</p>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button
          variant="primary"
          disabled={busy || (!give && role === ask.person.role)}
          icon={busy ? <Loader2 size={15} className="animate-spin" /> : undefined}
          onClick={async () => {
            setBusy(true);
            await onPick(role);
            setBusy(false);
          }}
          data-testid="role-confirm"
        >
          {give ? 'Give sign-in' : 'Change role'}
        </Button>
      </div>
    </Modal>
  );
}

function ConfirmModal({ title, body, confirm, danger, onClose, onConfirm }: { title: string; body: string; confirm: string; danger?: boolean; onClose: () => void; onConfirm: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal open onClose={onClose} size="sm" icon={<LockKeyhole size={18} className="text-accent" />} title={title} subtitle={body}>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button
          variant={danger ? 'danger' : 'primary'}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await onConfirm();
            setBusy(false);
          }}
        >
          {confirm}
        </Button>
      </div>
    </Modal>
  );
}

function PasswordModal({ person, password, why, onClose }: { person: AccessEntry; password: string; why: 'new' | 'reset'; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      icon={<KeyRound size={18} className="text-accent" />}
      title={why === 'new' ? `${person.displayName} can sign in` : `New one-time password for ${person.displayName}`}
      subtitle="Give this to them yourself (in person or over a call). It is shown only now: FlightDeck keeps only its hash and e-mails nothing. They must choose their own password at first sign-in."
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13.5px]">
        <dt className="text-muted">Username</dt>
        <dd className="font-mono font-semibold text-ink">{person.username}</dd>
        <dt className="text-muted">One-time password</dt>
        <dd className="font-mono text-[15px] font-bold tracking-wide text-ink" data-testid="one-time-password">{password}</dd>
      </dl>
      <div className="mt-4 flex justify-end gap-2">
        <Button
          variant="secondary"
          icon={copied ? <Check size={15} /> : <Copy size={15} />}
          onClick={() => {
            void navigator.clipboard?.writeText(password).then(() => setCopied(true), () => setCopied(false));
          }}
        >
          {copied ? 'Copied' : 'Copy password'}
        </Button>
        <Button variant="primary" onClick={onClose}>Done</Button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- screens

function PersonScreens({ person, rules, onRules, onClose }: { person: AccessEntry; rules: AccessRules; onRules: (r: AccessRules) => void; onClose: () => void }) {
  const perms = useStore((s) => s.sim.perms);
  const { toast } = useActions();
  const [busy, setBusy] = useState<string | null>(null);
  const set = async (screen: string, open: boolean | null) => {
    setBusy(screen);
    const r = await setScreenRule('user', String(person.id), screen, open);
    setBusy(null);
    if (r.ok) onRules(r.data);
    else toast({ tone: 'warn', title: 'Not changed', body: r.message });
  };
  return (
    <Drawer
      open
      onClose={onClose}
      width={560}
      title={`${person.displayName}’s screens`}
      subtitle={`${roleLabel(person.role)}. “Role” follows what the ${roleLabel(person.role).toLowerCase()} role sees; Open or Closed is for this person only. Closing a screen hides it and the server refuses its data; opening one never gives actions the role does not allow.`}
    >
      <ul className="divide-y divide-line">
        {GIVEABLE_SCREENS.map((s) => {
          const v = forPerson(perms, rules, person, s);
          const value = v.source === 'person' ? (v.open ? 'open' : 'closed') : 'role';
          return (
            <li key={s.id} className="flex items-center justify-between gap-3 py-2.5" data-testid="person-screen" data-screen={s.id}>
              <span className="leading-tight">
                <span className="block text-[13.5px] font-semibold text-ink">{s.label}</span>
                <span className="block text-[12px] text-muted">Role: {v.roleOpen ? 'open' : 'closed'}{v.source === 'person' ? ' · set for this person' : ''}</span>
              </span>
              <span className="flex items-center gap-2">
                {busy === s.id && <Loader2 size={14} className="animate-spin text-muted" />}
                <Segmented<'role' | 'open' | 'closed'>
                  label={`${s.label} for ${person.displayName}`}
                  size="sm"
                  value={value}
                  onChange={(next) => void set(s.id, next === 'role' ? null : next === 'open')}
                  options={[
                    { value: 'role', label: 'Role' },
                    { value: 'open', label: 'Open' },
                    { value: 'closed', label: 'Closed' },
                  ]}
                />
              </span>
            </li>
          );
        })}
      </ul>
    </Drawer>
  );
}

function RoleScreens({ view, onRules }: { view: AccessView; onRules: (r: AccessRules) => void }) {
  const perms = useStore((s) => s.sim.perms);
  const { toast } = useActions();
  const [busy, setBusy] = useState<string | null>(null);
  const set = async (role: Role, screen: string, open: boolean | null) => {
    setBusy(`${role}:${screen}`);
    const r = await setScreenRule('role', role, screen, open);
    setBusy(null);
    if (r.ok) onRules(r.data);
    else toast({ tone: 'warn', title: 'Not changed', body: r.message });
  };
  const changed = Object.values(view.rules.roles).reduce((n, m) => n + Object.keys(m).length, 0);
  return (
    <Section
      title="Screens by role"
      subtitle={`Which screens each role sees. A ring marks a change from FlightDeck’s built-in rule (${changed} now); switch it back to remove the change. Rules for one person, under People, come first. The Super admin screens stay yours only.`}
    >
      <Card>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px] text-left text-[13px]">
            <thead>
              <tr className="text-[11.5px] font-semibold uppercase tracking-wide text-muted">
                <th className="sticky left-0 bg-surface pb-2 pr-3">Screen</th>
                {GRANTABLE.map((r) => <th key={r} className="px-1 pb-2 text-center" title={ROLES[r].label}>{ROLES[r].short}</th>)}
              </tr>
            </thead>
            <tbody>
              {GIVEABLE_SCREENS.map((s) => (
                <tr key={s.id} className="border-t border-line" data-testid="role-screen-row" data-screen={s.id}>
                  <td className="sticky left-0 bg-surface py-2 pr-3 font-semibold text-ink">{s.label}</td>
                  {GRANTABLE.map((r) => {
                    const v = forRole(perms, view.rules, r, s);
                    return (
                      <td key={r} className="px-1 py-2 text-center">
                        <span className={`inline-flex rounded-full p-0.5 ${v.changed ? 'ring-2 ring-accent' : ''}`} title={v.changed ? `Changed: built-in rule is ${v.builtIn ? 'open' : 'closed'}` : 'Built-in rule'}>
                          {busy === `${r}:${s.id}` ? (
                            <Loader2 size={16} className="m-1 animate-spin text-muted" />
                          ) : (
                            <Toggle size="sm" checked={v.open} label={`${s.label} for ${ROLES[r].label}`} onChange={(open) => void set(r, s.id, roleRuleFor(v.builtIn, open))} />
                          )}
                        </span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </Section>
  );
}
