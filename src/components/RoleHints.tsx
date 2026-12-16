import { motion } from 'framer-motion';
import { BrickWall, Code2, EyeOff, Lock, Repeat } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { PLAYABLE } from '../data/people';
import { ROLES, rolesWith } from '../domain/roles';
import type { Permission, Role } from '../domain/types';
import { useActions, useCanSwitchSeat, useExpert, usePersona } from '../store/hooks';
import { useStore } from '../store/useStore';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';

/**
 * Shown where content is hidden by a Chinese wall. It explains why, in plain words,
 * instead of silently leaving a gap: the jury should see the wall working.
 */
export function WallNotice({ reason, compact, className }: { reason: string; compact?: boolean; className?: string }) {
  return (
    <div className={cn('relative overflow-hidden rounded-xl border-2 border-dashed border-[color-mix(in_srgb,var(--wall)_55%,transparent)] bg-[color-mix(in_srgb,var(--wall)_6%,var(--surface))]', compact ? 'px-3 py-2' : 'px-4 py-3.5', className)}>
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.07]"
        style={{ backgroundImage: 'repeating-linear-gradient(135deg, var(--wall) 0 2px, transparent 2px 10px)' }}
        aria-hidden="true"
      />
      <div className="relative flex items-start gap-2.5">
        <BrickWall size={compact ? 15 : 18} className="mt-0.5 shrink-0 text-wall" aria-hidden="true" />
        <div className="min-w-0">
          {!compact && <div className="text-[12px] font-bold uppercase tracking-[0.08em] text-bad-ink">Behind a wall</div>}
          <div className={cn('text-ink-2', compact ? 'text-[12.5px]' : 'text-[13.5px]')}>{reason}</div>
        </div>
        <EyeOff size={15} className="ml-auto mt-0.5 shrink-0 text-faint" aria-hidden="true" />
      </div>
    </div>
  );
}

/**
 * When the current role can't do something, say who can and offer a one-click switch to
 * that persona (the demo's "multi-role" moment).
 */
export function NeedRole({ permission, why, roles: rolesIn, className }: { permission?: Permission; why?: string; roles?: Role[]; className?: string }) {
  const perms = useStore((s) => s.sim.perms);
  const persona = usePersona();
  const { setPersona } = useActions();
  const canSwitch = useCanSwitchSeat();
  const roles = rolesIn ?? (permission ? rolesWith(perms, permission) : []);
  // Only the super admin may switch seats; everyone else just sees who can.
  const targets = canSwitch ? PLAYABLE.filter((p) => roles.includes(p.role) && p.id !== persona.id) : [];
  return (
    <div className={cn('flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 py-2 text-[13px] text-ink-2', className)}>
      <Lock size={14} className="text-muted" aria-hidden="true" />
      <span className="flex-1">{why ?? `${ROLES[persona.role].label}s can’t do this.`} {roles.length > 0 && <>It’s for: {roles.map((r) => ROLES[r].label).join(', ')}.</>}</span>
      {targets.slice(0, 2).map((p) => (
        <Button key={p.id} size="sm" variant="ghost" icon={<Repeat size={13} />} onClick={() => setPersona(p.id)}>
          View as {p.name.split(' ')[0]}
        </Button>
      ))}
    </div>
  );
}

/** Technical detail: always shown in Expert view; one click away in Simple view. */
export function TechReveal({ children, label = 'Show the tech', className }: { children: ReactNode; label?: string; className?: string }) {
  const expert = useExpert();
  const [open, setOpen] = useState(false);
  if (expert) return <div className={className}>{children}</div>;
  return (
    <div className={className}>
      <button type="button" onClick={() => setOpen((v) => !v)} className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[12.5px] font-semibold text-accent hover:bg-accent-soft" aria-expanded={open}>
        <Code2 size={13} />
        {open ? 'Hide the tech' : label}
      </button>
      {open && (
        <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} className="mt-2">
          {children}
        </motion.div>
      )}
    </div>
  );
}

/** Only renders in Expert view. */
export function ExpertOnly({ children }: { children: ReactNode }) {
  return useExpert() ? <>{children}</> : null;
}
