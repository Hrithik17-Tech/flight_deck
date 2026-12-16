import { ChevronDown, CirclePause, FlaskConical, Power, Zap } from 'lucide-react';
import { useState } from 'react';
import { triggerById } from '../../data/automations';
import { personaById } from '../../data/people';
import { automationStage, canPause, createRights, hasDryRun, listJoin, lowerFirst, MODE_LABEL, roleWord, runsToday, STAGE_LABEL, type AutomationStage } from '../../domain/automations';
import type { Automation } from '../../domain/types';
import { LevelBadge } from '../../components/badges';
import { ExpertOnly } from '../../components/RoleHints';
import { useActions, useCan, useNames, useNow, usePersona } from '../../store/hooks';
import { useStore } from '../../store/useStore';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { cn } from '../../ui/cn';
import { Icon } from '../../ui/Icon';
import { CodeBlock, TimeAgo } from '../../ui/Layout';
import { HowItRuns } from './HowItRuns';

const STAGE_TONE: Record<AutomationStage, 'good' | 'warn' | 'neutral'> = { fresh: 'neutral', tested: 'warn', on: 'good', paused: 'neutral' };

function ruleAsCode(a: Automation): string {
  return [
    `automation: ${a.id}   # saved by ${a.ownerId}, snapshot of the catalogue`,
    'when:',
    `  event: ${a.triggerId}${a.atHour !== undefined ? `   # EventBridge Scheduler, ${a.atHour}:00 IST` : ''}`,
    `  project: ${a.project}`,
    `  env: ${a.env}`,
    'do:',
    `  command: ${a.commandId ?? 'fc.message'}`,
    `  agent: ${a.agentId}${a.subagentId ? `   # with ${a.subagentId}` : ''}`,
    `  mode: ${a.mode}   # L${a.level}`,
    `  factors: { where: ${a.factors.where}, undo: ${a.factors.undo}, data: ${a.factors.data}, reach: ${a.factors.reach}, cost: ${a.factors.cost} }`,
    `tell: [${a.tell.join(', ')}]   # notifier → Google Chat`,
    `limits: { max_runs_per_day: ${a.maxPerDay}, dry_run_first: true, loop_guard: true }`,
    `status: ${a.status}`,
  ].join('\n');
}

export function AutomationRow({ a }: { a: Automation }) {
  const [open, setOpen] = useState(false);
  const persona = usePersona();
  const perms = useStore((s) => s.sim.perms);
  const now = useNow();
  const names = useNames();
  const { setAutomationStatus, tryAutomation } = useActions();
  const trigger = triggerById(a.triggerId);
  const owner = personaById(a.ownerId);
  const stage = automationStage(a);
  const rights = createRights(perms, persona.role, a.mode, a.level, a.env);
  const mayPause = canPause(perms, persona.role, persona.id, a);
  const agent = a.agentId === 'fc' ? 'Flight Control' : names[a.agentId] ?? `${a.agentId} agent`;
  const today = runsToday(a, now);
  const tryLabel = a.status === 'trial' ? 'Test' : 'Simulate the trigger';
  const mayRun = useCan('automations.manage');
  return (
    <Card padded={false} className={cn(a.status === 'paused' && 'opacity-80')} data-testid={`automation-${a.id}`}>
      <div className="flex flex-wrap items-start gap-3 p-4">
        <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-3 text-ink-2">
          <Icon name={trigger?.icon} size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[15.5px] font-bold text-ink">{a.name}</h3>
            <Badge tone={STAGE_TONE[stage]}>{STAGE_LABEL[stage]}</Badge>
            <LevelBadge level={a.level} />
            <span className="text-[12px] font-semibold text-muted">{MODE_LABEL[a.mode]}</span>
          </div>
          <p className="mt-1 text-[13.5px] text-ink-2">
            <b className="text-ink">When</b> {lowerFirst(a.triggerLabel)} <span className="text-muted">({a.scope})</span> → <b className="text-ink">{agent}</b> {a.mode === 'ask' ? 'gets ready to' : 'will'} {lowerFirst(a.actionLabel)}
            {a.tell.length ? <> → tells {listJoin(a.tell.map(roleWord))}</> : null}.
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted">
            <span>Owner: <b className="text-ink-2">{owner?.name ?? a.ownerId}</b></span>
            <span>Runs today: <b className="text-ink-2">{today}/{a.maxPerDay}</b></span>
            {a.runs[0] && <span>Last run: <TimeAgo at={a.runs[0].at} /></span>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {a.status !== 'paused' && mayRun && (
            <Button size="sm" variant="ghost" icon={a.status === 'trial' ? <FlaskConical size={14} /> : <Zap size={14} />} onClick={() => tryAutomation(a.id)}>
              {tryLabel}
            </Button>
          )}
          {a.status !== 'on' && rights.ok && (
            <Button
              size="sm"
              variant="good"
              icon={<Power size={14} />}
              disabled={!hasDryRun(a)}
              title={hasDryRun(a) ? 'Flight Control starts watching for it' : 'Test it once first'}
              onClick={() => setAutomationStatus(a.id, 'on')}
            >
              Switch on
            </Button>
          )}
          {a.status !== 'paused' && mayPause && (
            <Button size="sm" variant="ghost" icon={<CirclePause size={14} />} onClick={() => setAutomationStatus(a.id, 'paused')}>
              Pause
            </Button>
          )}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12.5px] font-semibold text-accent hover:bg-accent-soft"
          >
            {open ? 'Less' : `How it runs · history (${a.runs.length})`}
            <ChevronDown size={14} className={cn('transition-transform', open && 'rotate-180')} aria-hidden="true" />
          </button>
        </div>
      </div>
      {a.status === 'trial' && !hasDryRun(a) && (
        <div className="mx-4 mb-3 rounded-lg border border-dashed border-[color-mix(in_srgb,var(--warn)_55%,transparent)] px-3 py-2 text-[12.5px] text-ink-2">
          A new automation is not on yet. Press <b>Test</b> to see exactly what it would do; nothing changes. Then it can be switched on.
        </div>
      )}
      {open && (
        <div className="space-y-4 border-t border-line p-4">
          <HowItRuns run={{ source: trigger?.source ?? 'its trigger', agentId: a.agentId, subagentId: a.subagentId, actionLabel: a.actionLabel, level: a.level, mode: a.mode, tell: a.tell, undo: a.undo, ownerName: owner?.name.split(' ')[0] }} />
          <div>
            <div className="mb-1.5 text-[12px] font-bold uppercase tracking-widest text-faint">History</div>
            {a.runs.length === 0 ? (
              <p className="text-[13px] text-muted">No runs yet.</p>
            ) : (
              <ul className="space-y-1.5">
                {a.runs.map((r) => (
                  <li key={r.id} className="flex gap-2 text-[13px]">
                    <span className="w-24 shrink-0 text-muted"><TimeAgo at={r.at} /></span>
                    <Badge tone={r.dry ? 'neutral' : r.result === 'skipped' ? 'warn' : r.result === 'asked' ? 'person' : 'good'}>{r.dry ? 'test' : r.result}</Badge>
                    <span className="min-w-0 text-ink-2">{r.text}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <ExpertOnly>
            <CodeBlock title={`flight-control/automations/${a.id}.yaml`} code={ruleAsCode(a)} maxHeight={260} />
          </ExpertOnly>
        </div>
      )}
    </Card>
  );
}
