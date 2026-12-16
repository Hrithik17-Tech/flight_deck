import confetti from 'canvas-confetti';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRight, CheckCircle2, Circle, Medal, Trophy } from 'lucide-react';
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { MISSIONS, pilotRank, xpOf } from '../domain/missions';
import { ROLES } from '../domain/roles';
import { useCanSwitchSeat, useMyMissions, usePersona } from '../store/hooks';
import { useStore } from '../store/useStore';
import { Badge } from '../ui/Badge';
import { Drawer } from '../ui/Modal';
import { ProgressBar } from '../ui/Meters';
import { cn } from '../ui/cn';

export function MissionsDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const persona = usePersona();
  const done = useStore((s) => s.missionsDone);
  const setPersona = useStore((s) => s.actions.setPersona);
  const canSwitch = useCanSwitchSeat();
  const navigate = useNavigate();
  const mine = useMyMissions();
  const xp = xpOf(done);
  const rank = pilotRank(xp);
  const others = MISSIONS.filter((m) => m.role !== 'everyone' && m.role !== persona.role);
  return (
    <Drawer open={open} onClose={onClose} title="Missions" subtitle="Short tasks that show how FlightDeck works. Each role has its own." width={460}>
      <div className="mb-5 rounded-2xl border border-line bg-[linear-gradient(135deg,color-mix(in_srgb,var(--warn)_14%,var(--surface)),var(--surface))] p-4">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-warn text-[#1a1200]">
            <Medal size={22} />
          </span>
          <div className="flex-1">
            <div className="font-display text-lg font-extrabold text-ink">{rank.rank}</div>
            <div className="text-[12.5px] text-muted">
              {xp} XP{rank.next ? ` · ${rank.next - xp} to the next rank` : ' · top rank'}
            </div>
          </div>
          <Badge tone="warn" icon={<Trophy size={12} />}>
            {done.length}/{MISSIONS.length}
          </Badge>
        </div>
        <ProgressBar className="mt-3" value={rank.next ? xp / rank.next : 1} color="var(--warn)" label="Rank progress" />
      </div>

      <h3 className="mb-2 text-[12px] font-bold uppercase tracking-widest text-faint">As {ROLES[persona.role].label}</h3>
      <ul className="space-y-2">
        {mine.map((m) => {
          const isDone = done.includes(m.id);
          return (
            <li key={m.id}>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  navigate(m.route);
                }}
                className={cn('group flex w-full items-start gap-3 rounded-2xl border p-3 text-left transition-colors', isDone ? 'border-[color-mix(in_srgb,var(--good)_40%,transparent)] bg-[color-mix(in_srgb,var(--good)_7%,var(--surface))]' : 'border-line bg-surface hover:border-line-2')}
              >
                {isDone ? <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-good" /> : <Circle size={20} className="mt-0.5 shrink-0 text-faint" />}
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className={cn('text-[14px] font-bold', isDone ? 'text-ink-2' : 'text-ink')}>{m.title}</span>
                    {m.role === 'everyone' && <Badge>Anyone</Badge>}
                  </span>
                  <span className="mt-0.5 block text-[12.5px] text-muted">{m.plain}</span>
                  <span className="mt-1.5 flex items-center gap-2 text-[12px] font-semibold text-ink-2">
                    +{m.xp} XP · badge “{m.badge}”
                  </span>
                </span>
                {!isDone && <ArrowRight size={16} className="mt-1 shrink-0 text-muted transition-transform group-hover:translate-x-0.5" />}
              </button>
            </li>
          );
        })}
      </ul>

      <h3 className="mt-6 mb-2 text-[12px] font-bold uppercase tracking-widest text-faint">Other roles’ missions</h3>
      <ul className="space-y-1.5">
        {others.map((m) => {
          const role = m.role === 'everyone' ? persona.role : m.role;
          return (
            <li key={m.id} className="flex items-center gap-2 rounded-xl px-2 py-1.5 text-[13px]">
              {done.includes(m.id) ? <CheckCircle2 size={15} className="text-good" /> : <Circle size={15} className="text-faint" />}
              <span className="flex-1 text-ink-2">{m.title}</span>
              {canSwitch ? (
              <button
                type="button"
                className="rounded-md px-2 py-0.5 text-[12px] font-semibold text-accent hover:bg-accent-soft"
                onClick={() => {
                  const personaId = PERSONA_FOR_ROLE[role];
                  if (personaId) setPersona(personaId);
                  onClose();
                  navigate(m.route);
                }}
              >
                Try as {ROLES[role].short}
              </button>
              ) : (
                <span className="text-[12px] text-faint">{ROLES[role].short}</span>
              )}
            </li>
          );
        })}
      </ul>
    </Drawer>
  );
}

const PERSONA_FOR_ROLE: Record<string, string> = {
  requester: 'asha',
  product_owner: 'rohan',
  developer: 'kabir',
  tech_lead: 'farah',
  qa: 'ishita',
  manager: 'vikram',
  head_of_tech: 'rajiv',
  finance: 'neha',
  admin: 'sam',
  security: 'imran',
  cloud: 'meera',
};

/** A badge pops in with confetti when a mission completes. */
export function MissionCelebration() {
  const next = useStore((s) => s.celebrations[0]);
  const reduce = useStore((s) => s.prefs.reduceMotion);
  const dismiss = useStore((s) => s.actions.dismissCelebration);
  useEffect(() => {
    if (!next) return undefined;
    if (!reduce && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      confetti({ particleCount: 90, spread: 70, startVelocity: 38, origin: { x: 0.5, y: 0.25 }, colors: ['#f2a600', '#257de0', '#00b894', '#f47230', '#6a4ce2'], disableForReducedMotion: true });
    }
    const t = setTimeout(dismiss, 4200);
    return () => clearTimeout(t);
  }, [next, reduce, dismiss]);
  return (
    <AnimatePresence>
      {next && (
        <motion.div
          key={next.id}
          initial={{ opacity: 0, y: -30, scale: 0.9 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -20 }}
          className="fixed top-20 left-1/2 z-90 w-[min(420px,calc(100vw-32px))] -translate-x-1/2"
          role="status"
        >
          <button type="button" onClick={dismiss} className="flex w-full items-center gap-3 rounded-2xl border border-[color-mix(in_srgb,var(--warn)_55%,transparent)] bg-surface p-3.5 text-left shadow-pop">
            <motion.span initial={{ rotate: -20, scale: 0.6 }} animate={{ rotate: 0, scale: 1 }} transition={{ type: 'spring', stiffness: 300, damping: 12 }} className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-warn text-[#1a1200]">
              <Trophy size={24} />
            </motion.span>
            <span className="min-w-0 flex-1">
              <span className="block text-[11.5px] font-bold uppercase tracking-widest text-warn-ink">Mission complete · +{next.xp} XP</span>
              <span className="block font-display text-[17px] font-extrabold text-ink">{next.title}</span>
              <span className="block text-[12.5px] text-muted">Badge earned: “{next.badge}”</span>
            </span>
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
