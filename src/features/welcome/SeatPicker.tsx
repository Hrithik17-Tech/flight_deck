import { motion } from 'framer-motion';
import { ArrowRight, Check, Trophy } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { PLAYABLE } from '../../data/people';
import { missionsFor } from '../../domain/missions';
import { ROLES } from '../../domain/roles';
import type { Permission, Persona, Role } from '../../domain/types';
import { useActions, useCanSwitchSeat, usePersona } from '../../store/hooks';
import { useStore } from '../../store/useStore';
import { PersonAvatar } from '../../ui/Avatar';
import { cn } from '../../ui/cn';
import { laneVar } from '../../ui/colors';
import { useReveal } from './reveal';
import { SEAT_GROUPS, SEAT_SEES, type SeatGroup } from './welcomeData';

function firstMission(p: Persona, perms: Record<Role, Permission[]>): string {
  return missionsFor(p.role, perms).find((m) => m.role === p.role)?.title ?? 'Skip a night';
}

function SeatCard({ p, current, group, onPick, locked }: { p: Persona; current: boolean; group: SeatGroup; onPick: (p: Persona) => void; locked: boolean }) {
  const perms = useStore((st) => st.sim.perms);
  const disabled = locked && !current;
  return (
    <button
      type="button"
      onClick={() => onPick(p)}
      aria-pressed={current}
      disabled={disabled}
      title={disabled ? 'Your sign-in sets your seat. Only the super admin switches seats.' : undefined}
      className={cn(
        'group relative flex h-full w-full flex-col rounded-2xl border bg-surface p-3.5 text-left shadow-card transition-[transform,border-color,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-pop',
        current ? 'border-accent ring-2 ring-[color-mix(in_srgb,var(--accent)_35%,transparent)]' : 'border-line hover:border-line-2',
        disabled && 'cursor-default opacity-70 hover:translate-y-0 hover:shadow-card',
      )}
    >
      <span className="mb-2.5 inline-flex items-center gap-1.5 text-[11px] font-bold tracking-widest text-muted uppercase">
        <span className="h-2 w-2 rounded-full" style={{ background: laneVar(group.lane) }} aria-hidden="true" />
        {group.label}
      </span>
      <span className="flex items-center gap-3">
        <PersonAvatar id={p.id} size="lg" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] font-bold text-ink">{p.name}</span>
          <span className="block truncate text-[12.5px] font-semibold text-muted">{ROLES[p.role].label}</span>
        </span>
        {current ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-bold text-ink">
            <Check size={12} /> You
          </span>
        ) : disabled ? null : (
          <ArrowRight size={16} className="text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-ink" aria-hidden="true" />
        )}
      </span>
      <span className="mt-3 block text-[13px] leading-snug text-ink-2">{SEAT_SEES[p.role]}</span>
      <span className="mt-2.5 inline-flex items-center gap-1.5 text-[12px] text-muted">
        <Trophy size={12} className="text-warn-ink" aria-hidden="true" />
        First mission: {firstMission(p, perms)}
      </span>
    </button>
  );
}

export function SeatPicker() {
  const persona = usePersona();
  const { setPersona } = useActions();
  const locked = !useCanSwitchSeat();
  const navigate = useNavigate();
  const reveal = useReveal();
  const pick = (p: Persona) => {
    setPersona(p.id);
    navigate('/');
  };
  return (
    <section id="seats" className="mx-auto max-w-325 scroll-mt-24 py-12" aria-labelledby="seats-title">
      <motion.div {...reveal} className="mb-6 max-w-[70ch]">
        <div className="text-[12px] font-bold tracking-[0.12em] text-accent uppercase">Multi-role access</div>
        <h2 id="seats-title" className="mt-1 font-display text-[clamp(26px,3.2vw,40px)] leading-[1.05] font-extrabold tracking-[-0.02em] text-ink">
          {locked ? 'Eleven seats. Yours is set.' : 'Pick your seat.'}
        </h2>
        <p className="mt-2 text-[15.5px] text-muted">
          Eleven roles, one app. Each sees what its lane needs and nothing it shouldn’t: builders can’t see the hidden tests, testers can’t see the builder’s prompts, and nobody approves their own work.{' '}
          {locked ? 'Your sign-in puts you in your own seat; the others are here so you know who does what.' : 'As super admin, switch any time from the top bar.'}
        </p>
      </motion.div>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        {SEAT_GROUPS.flatMap((g) =>
          PLAYABLE.filter((p) => g.roles.includes(p.role)).map((p) => (
            <li key={p.id} className="min-w-0">
              <SeatCard p={p} group={g} current={p.id === persona.id} onPick={pick} locked={locked} />
            </li>
          )),
        )}
      </ul>
    </section>
  );
}
