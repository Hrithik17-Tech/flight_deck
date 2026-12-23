import { AnimatePresence, motion } from 'framer-motion';
import { Check, ChevronDown, FastForward, KeyRound, LogOut, Menu, Moon, PanelLeftOpen, Pause, Play, RotateCcw, ShieldCheck, Sun, SunMoon, Trophy } from 'lucide-react';
import { ChangePasswordDialog } from '../auth/ChangePasswordDialog';
import { useAuth } from '../auth/useAuth';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PLAYABLE } from '../data/people';
import { ERAS, MODES, eraInfo } from '../domain/era';
import { xpOf } from '../domain/missions';
import { LANES, ROLES } from '../domain/roles';
import { fmtClock, fmtDay, isNight, isOfficeHours } from '../domain/time';
import type { Depth, Era, ThemePref } from '../domain/types';
import { useActions, useCanSwitchSeat, useExpert, useMyMissions, useMyName, usePersona } from '../store/hooks';
import { SPEEDS, useStore } from '../store/useStore';
import { IconButton } from '../ui/Button';
import { cn } from '../ui/cn';
import { laneVar } from '../ui/colors';
import { Segmented } from '../ui/Controls';
import { PersonAvatar } from '../ui/Avatar';
import { ProgressRing } from '../ui/Meters';
import { Brand } from './Sidebar';

function useClickAway(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, close]);
  return ref;
}

function Popover({ open, children, align = 'left', width = 360 }: { open: boolean; children: ReactNode; align?: 'left' | 'right'; width?: number }) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0, y: -6, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.98 }}
          transition={{ duration: 0.14 }}
          className={cn('absolute top-[calc(100%+8px)] z-60 max-h-[75vh] overflow-y-auto rounded-2xl border border-line bg-surface p-2 shadow-pop', align === 'right' ? 'right-0' : 'left-0')}
          style={{ width: `min(${width}px, calc(100vw - 24px))` }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

const GROUPS: { label: string; roles: string[] }[] = [
  { label: 'Business & UAT', roles: ['requester', 'product_owner'] },
  { label: 'Build', roles: ['developer', 'tech_lead', 'manager'] },
  { label: 'Test', roles: ['qa'] },
  { label: 'Leadership', roles: ['head_of_tech', 'finance'] },
  { label: 'Platform & safety', roles: ['admin', 'security', 'cloud'] },
];

/** Who is signed in, their password, and the way out. */
function AccountFooter({ onDone, onChangePassword }: { onDone: () => void; onChangePassword: () => void }) {
  const user = useAuth((s) => s.user);
  const signOut = useAuth((s) => s.actions.signOut);
  const [leaving, setLeaving] = useState(false);
  if (!user) return null;
  return (
    <div className="mx-2 mt-2 flex flex-wrap items-center justify-end gap-2 border-t border-line pt-2" data-testid="account-footer">
      <span className="w-full min-w-0 text-[12.5px] leading-tight text-muted">
        <span className="flex items-center gap-1 font-semibold text-ink">
          {user.superAdmin && <ShieldCheck size={13} className="shrink-0 text-accent" aria-hidden="true" />}
          {user.displayName}
        </span>
        <span className="block truncate">Signed in as {user.username}{user.superAdmin ? ' · super admin' : ''}</span>
      </span>
      <button
        type="button"
        onClick={onChangePassword}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 px-2.5 text-[12.5px] font-semibold text-ink-2 hover:bg-surface-2"
      >
        <KeyRound size={14} aria-hidden="true" />
        Change password
      </button>
      <button
        type="button"
        disabled={leaving}
        onClick={() => {
          setLeaving(true);
          void signOut().finally(onDone);
        }}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 px-2.5 text-[12.5px] font-semibold text-ink-2 hover:bg-surface-2 disabled:opacity-50"
      >
        <LogOut size={14} aria-hidden="true" />
        {leaving ? 'Signing out…' : 'Sign out'}
      </button>
    </div>
  );
}

export function PersonaSwitcher() {
  const persona = usePersona();
  const myName = useMyName();
  const { setPersona } = useActions();
  const canSwitch = useCanSwitchSeat();
  const [open, setOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const ref = useClickAway(open, () => setOpen(false));
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup={canSwitch ? 'listbox' : 'menu'}
        aria-expanded={open}
        data-testid="seat-button"
        className="flex items-center gap-2.5 rounded-2xl border border-line bg-surface py-1 pl-1 pr-2.5 shadow-card transition-colors hover:border-line-2"
      >
        <PersonAvatar id={persona.id} size="sm" />
        <span className="hidden max-w-42.5 text-left leading-tight whitespace-nowrap sm:block">
          <span className="block truncate text-[13px] font-bold text-ink">{myName}</span>
          <span className="flex items-center gap-1 truncate text-[11.5px] text-muted">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: laneVar(persona.lane) }} aria-hidden="true" />
            {ROLES[persona.role].label}
          </span>
        </span>
        <ChevronDown size={15} className="text-muted" />
      </button>
      <Popover open={open} width={380}>
        {!canSwitch && (
          <div className="px-2 pt-1 pb-1">
            <div className="font-display text-[15px] font-bold text-ink">Your seat: {ROLES[persona.role].label}</div>
            <div className="text-[12.5px] text-muted">Your sign-in sets your seat. Walls decide what it can see and sign. Only the super admin switches seats.</div>
          </div>
        )}
        {canSwitch && (
          <div className="px-2 pt-1 pb-2">
            <div className="font-display text-[15px] font-bold text-ink">Which seat?</div>
            <div className="text-[12.5px] text-muted">As super admin you can sit in any seat. Every role sees FlightDeck differently. Walls decide what each can see and sign.</div>
          </div>
        )}
        {canSwitch && GROUPS.map((g) => (
          <div key={g.label} className="mb-1">
            <div className="px-2 pt-2 pb-1 text-[11px] font-bold uppercase tracking-widest text-faint">{g.label}</div>
            {PLAYABLE.filter((p) => g.roles.includes(p.role)).map((p) => (
              <button
                key={p.id}
                type="button"
                role="option"
                aria-selected={p.id === persona.id}
                onClick={() => {
                  setPersona(p.id);
                  setOpen(false);
                }}
                className={cn('flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors hover:bg-surface-2', p.id === persona.id && 'bg-accent-soft')}
              >
                <PersonAvatar id={p.id} size="md" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13.5px] font-bold text-ink">
                    {p.name} <span className="font-semibold text-muted">· {ROLES[p.role].label}</span>
                  </span>
                  <span className="block truncate text-[12px] text-muted">{p.blurb}</span>
                </span>
                {p.id === persona.id && <Check size={16} className="text-accent" />}
              </button>
            ))}
          </div>
        ))}
        <div className="mx-2 mt-1 rounded-xl bg-surface-2 px-3 py-2 text-[12px] text-muted">
          Lane walls: {Object.values(LANES).slice(0, 4).map((l) => l.label).join(' · ')}. Only finished work crosses, through Flight Control.
        </div>
        <AccountFooter
          onDone={() => setOpen(false)}
          onChangePassword={() => {
            setOpen(false);
            setPasswordOpen(true);
          }}
        />
      </Popover>
      <ChangePasswordDialog open={passwordOpen} onClose={() => setPasswordOpen(false)} />
    </div>
  );
}

export function EraSwitcher() {
  const era = useStore((s) => s.sim.era);
  const { setEra } = useActions();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<Era | null>(null);
  const ref = useClickAway(open, () => {
    setOpen(false);
    setConfirm(null);
  });
  const info = eraInfo(era);
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex h-10 items-center gap-2 rounded-xl border border-line bg-surface px-3 text-left shadow-card hover:border-line-2">
        <span className="font-mono text-[11px] font-bold text-accent">P{info.phase}</span>
        <span className="hidden leading-tight whitespace-nowrap md:block">
          <span className="block text-[12.5px] font-bold text-ink">{info.short}</span>
          <span className="block text-[11px] text-muted">{MODES[info.mode].label}</span>
        </span>
        <ChevronDown size={14} className="text-muted" />
      </button>
      <Popover open={open} width={400}>
        <div className="px-2 pt-1 pb-2">
          <div className="font-display text-[15px] font-bold text-ink">Time machine</div>
          <div className="text-[12.5px] text-muted">Jump to a phase of the roadmap. The floor, the crew and how TDRF and JIRA are used all change.</div>
        </div>
        {ERAS.map((e) => (
          <div key={e.id} className={cn('rounded-xl p-2', e.id === era && 'bg-accent-soft')}>
            <button type="button" className="flex w-full items-start gap-3 text-left" onClick={() => (e.id === era ? setOpen(false) : setConfirm(e.id))}>
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface-3 font-mono text-[12px] font-bold text-ink">P{e.phase}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-bold text-ink">
                  {e.label} <span className="font-semibold text-muted">· {e.when}</span>
                </span>
                <span className="block text-[12px] text-muted">{e.summary}</span>
                <span className="mt-1 inline-flex gap-2 text-[11.5px] text-ink-2">
                  <span>≈{e.agentsTarget} agents</span>·<span>{MODES[e.mode].label}</span>
                </span>
              </span>
            </button>
            {confirm === e.id && (
              <div className="mt-2 flex items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-2 text-[12.5px]">
                <span className="flex-1 text-ink-2">Jump here? Demo changes in this phase reset.</span>
                <button type="button" className="rounded-md bg-primary px-2.5 py-1 font-semibold text-primary-ink" onClick={() => { setEra(e.id); setOpen(false); setConfirm(null); }}>
                  Jump
                </button>
              </div>
            )}
          </div>
        ))}
      </Popover>
    </div>
  );
}

export function ClockControls() {
  const now = useStore((s) => s.sim.now);
  const clock = useStore((s) => s.clock);
  const { play, pause, setSpeed, skipNight } = useActions();
  const night = isNight(now);
  const office = isOfficeHours(now);
  const ff = Boolean(clock.fastForwardTo);
  const expert = useExpert();
  return (
    <div className="flex h-10 items-center gap-1 rounded-xl border border-line bg-surface pl-2.5 pr-1 shadow-card">
      <span className={cn('flex items-center gap-1.5', ff && 'animate-pulse-soft')} title={office ? 'Office hours: people and agents both working' : 'After hours: agents keep working, people are off'}>
        {night ? <Moon size={15} className="text-[#a5b4fc]" /> : <Sun size={15} className="text-[#f5b544]" />}
        <span className="leading-tight whitespace-nowrap">
          <span className="block font-mono text-[13px] font-bold text-ink tabular-nums">{fmtClock(now)}</span>
          <span className="hidden text-[10.5px] text-muted 2xl:block">{fmtDay(now)} · IST</span>
        </span>
      </span>
      <span className="mx-1 h-6 w-px bg-line" aria-hidden="true" />
      <IconButton size="sm" label={clock.playing ? 'Pause the demo clock' : 'Play the demo clock'} onClick={() => (clock.playing ? pause() : play())}>
        {clock.playing ? <Pause size={15} /> : <Play size={15} />}
      </IconButton>
      <div className={expert ? 'hidden 2xl:block' : 'hidden'}>
        <Segmented
          size="sm"
          label="Demo speed"
          value={String(clock.perSecond)}
          onChange={(v) => setSpeed(Number(v))}
          options={SPEEDS.map((s) => ({ value: String(s.perSecond), label: s.label, title: `${s.perSecond} demo minute${s.perSecond > 1 ? 's' : ''} per second` }))}
        />
      </div>
      {expert && (
        <button
          type="button"
          className="inline-flex h-8 items-center rounded-lg px-2 text-[12px] font-bold whitespace-nowrap text-ink-2 hover:bg-surface-3 2xl:hidden"
          title="Change the demo speed"
          onClick={() => {
            const i = SPEEDS.findIndex((s) => s.perSecond === clock.perSecond);
            setSpeed(SPEEDS[(i + 1) % SPEEDS.length].perSecond);
          }}
        >
          {SPEEDS.find((s) => s.perSecond === clock.perSecond)?.label ?? 'Live'}
        </button>
      )}
      <button
        type="button"
        onClick={skipNight}
        disabled={ff}
        className="ml-1 inline-flex h-8 items-center gap-1.5 rounded-lg bg-[linear-gradient(135deg,#1e1b4b,#0b1626)] px-2.5 text-[12.5px] font-semibold whitespace-nowrap text-white shadow-card hover:opacity-90 disabled:opacity-60"
        title="Fast-forward through tonight to 9 AM and see what the agents did"
      >
        <FastForward size={14} />
        <span className="hidden xl:inline">{ff ? 'Night passing…' : 'Skip the night'}</span>
      </button>
    </div>
  );
}

export function ViewToggles() {
  const prefs = useStore((s) => s.prefs);
  const { setTheme, setDepth } = useActions();
  return (
    <div className="flex items-center gap-2">
      <Segmented<Depth>
        size="sm"
        label="How much detail"
        value={prefs.depth}
        onChange={setDepth}
        options={[
          { value: 'simple', label: 'Simple', title: 'Plain words only' },
          { value: 'expert', label: 'Expert', title: 'Add “Under the hood” to every screen and open all tech details' },
        ]}
      />
      <Segmented<ThemePref>
        size="sm"
        label="Colours"
        value={prefs.theme}
        onChange={setTheme}
        options={[
          { value: 'day', label: <Sun size={14} aria-label="Day" />, title: 'Day' },
          { value: 'auto', label: <SunMoon size={14} aria-label="Auto" />, title: 'Follow my device' },
          { value: 'night', label: <Moon size={14} aria-label="Night" />, title: 'Night' },
        ]}
      />
    </div>
  );
}

export function MissionsButton({ onOpen }: { onOpen: () => void }) {
  const done = useStore((s) => s.missionsDone);
  const mine = useMyMissions();
  const doneMine = mine.filter((m) => done.includes(m.id)).length;
  return (
    <button type="button" onClick={onOpen} className="flex h-10 items-center gap-2 rounded-xl border border-line bg-surface pl-1.5 pr-3 shadow-card hover:border-line-2" aria-label="Missions">
      <ProgressRing value={mine.length ? doneMine / mine.length : 0} size={30} stroke={4} color="var(--warn)">
        <Trophy size={13} className="text-warn-ink" />
      </ProgressRing>
      <span className="hidden leading-tight whitespace-nowrap 2xl:block">
        <span className="block text-[12.5px] font-bold text-ink">
          {doneMine}/{mine.length} missions
        </span>
        <span className="block text-[11px] text-muted">{xpOf(done)} XP</span>
      </span>
      <span className="font-mono text-[12.5px] font-bold text-ink 2xl:hidden">
        {doneMine}/{mine.length}
      </span>
    </button>
  );
}

export function ResetButton() {
  const { resetDemo } = useActions();
  const [ask, setAsk] = useState(false);
  const ref = useClickAway(ask, () => setAsk(false));
  return (
    <div ref={ref} className="relative">
      <IconButton label="Reset the demo" onClick={() => setAsk((v) => !v)}>
        <RotateCcw size={17} />
      </IconButton>
      <Popover open={ask} align="right" width={280}>
        <div className="p-2">
          <div className="text-sm font-bold text-ink">Reset the demo?</div>
          <div className="mt-1 text-[12.5px] text-muted">Requests, budgets, agents and missions go back to the start of this phase.</div>
          <button type="button" className="mt-3 w-full rounded-lg bg-bad px-3 py-1.5 text-[13px] font-semibold text-white" onClick={() => { resetDemo(); setAsk(false); }}>
            Reset everything
          </button>
        </div>
      </Popover>
    </div>
  );
}

/** Wide screens: bring the hidden menu back (the menu has its own Hide button). */
function DockedMenuButton() {
  const open = useStore((s) => s.prefs.sidebar);
  const { setSidebar } = useActions();
  if (open) return null;
  return (
    <div className="hidden items-center gap-1 lg:flex">
      <IconButton label="Show the menu" title="Show the menu" onClick={() => setSidebar(true)}>
        <PanelLeftOpen size={18} />
      </IconButton>
      <Brand compact />
    </div>
  );
}

export function TopBar({ onMenu, onMissions }: { onMenu: () => void; onMissions: () => void }) {
  // Simple view's top bar has no speed controls, so the view switch fits in it from xl.
  const expert = useExpert();
  return (
    <div className="fd-glass sticky top-0 z-40 border-b border-line">
      {/* Phones: two rows (seat and phase with missions on top, the demo clock below). md and up: one row. */}
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 sm:px-5 md:h-16 md:flex-nowrap md:py-0">
        <IconButton label="Open menu" className="lg:hidden" onClick={onMenu}>
          <Menu size={18} />
        </IconButton>
        <DockedMenuButton />
        <PersonaSwitcher />
        <EraSwitcher />
        <div className="order-last flex w-full items-center justify-end gap-2 md:order-none md:ml-auto md:w-auto">
          <ClockControls />
          <div className={expert ? 'hidden 2xl:block' : 'hidden xl:block'}>
            <ViewToggles />
          </div>
        </div>
        <div className="ml-auto flex items-center gap-2 md:ml-0">
          <MissionsButton onOpen={onMissions} />
          <ResetButton />
        </div>
      </div>
    </div>
  );
}
