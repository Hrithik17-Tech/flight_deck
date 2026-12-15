import { CalendarClock, FlaskConical, Pause, Play, Power } from 'lucide-react';
import type { ReactNode } from 'react';
import { GROWTH_CREW } from '../../data/growthCrew';
import { MODE_LABEL } from '../../domain/automations';
import { WATCHES } from '../../domain/market';
import { GROWTH_MANAGERS_TEXT, type GrowthAction, type GrowthAutomation, type GrowthState } from '../../domain/radarAutomations';
import { ROLES } from '../../domain/roles';
import { fmtDayTime } from '../../domain/time';
import type { AutomationRun, AutomationStatus } from '../../domain/types';
import { useExpert } from '../../store/hooks';
import { Badge, type Tone } from '../../ui/Badge';
import { Button, type ButtonVariant } from '../../ui/Button';
import { Tip } from '../../ui/Layout';

const STATUS: Record<AutomationStatus, { label: string; tone: Tone }> = {
  trial: { label: 'Dry run', tone: 'warn' },
  on: { label: 'On', tone: 'good' },
  paused: { label: 'Paused', tone: 'neutral' },
};
const RESULT: Record<AutomationRun['result'], { label: string; tone: Tone }> = {
  would: { label: 'Dry run', tone: 'warn' },
  done: { label: 'Done', tone: 'good' },
  asked: { label: 'Asked', tone: 'person' },
  skipped: { label: 'Skipped', tone: 'neutral' },
};
/** Expert view shows this many recent runs; Simple view shows the last one. */
const LOG_EXPERT = 3;

const nameOf = (id: string): string => GROWTH_CREW.find((m) => m.id === id)?.name ?? id;

interface ActProps {
  allowed: boolean;
  why?: string;
  onClick: () => void;
  icon: ReactNode;
  variant?: ButtonVariant;
  children: ReactNode;
}

/** A button the seat may press, or a greyed one that says why not. */
function Act({ allowed, why, onClick, icon, variant = 'secondary', children }: ActProps) {
  const button = (
    <Button size="sm" variant={variant} icon={icon} onClick={onClick} disabled={!allowed}>
      {children}
    </Button>
  );
  return allowed ? button : <Tip text={why ?? GROWTH_MANAGERS_TEXT}>{button}</Tip>;
}

function RunLine({ run }: { run: AutomationRun }) {
  const r = RESULT[run.result];
  return (
    <li className="flex items-start gap-2 text-[12px] text-ink-2">
      <Badge tone={r.tone} className="shrink-0">{r.label}</Badge>
      <span className="min-w-0 flex-1"><span className="text-muted">{fmtDayTime(run.at)} · </span>{run.text}</span>
    </li>
  );
}

interface RowProps {
  automation: GrowthAutomation;
  state: GrowthState;
  canManage: boolean;
  act: (action: GrowthAction) => void;
}

/** One Radar automation: when, who, what; its status; dry run, switch on, run now or pause; and its run log. */
export function GrowthAutomationRow({ automation: a, state, canManage, act }: RowProps) {
  const expert = useExpert();
  const s = STATUS[state.status];
  const log = state.runs.slice(0, expert ? LOG_EXPERT : 1);
  const go = (type: GrowthAction['type']) => () => act({ type, id: a.id });
  return (
    <li className="grid gap-x-4 gap-y-2 py-3.5 lg:grid-cols-[12rem_minmax(0,1fr)_auto]" data-testid="growth-automation" data-status={state.status}>
      <div className="flex items-start gap-2 text-[13px] font-semibold text-ink">
        <CalendarClock size={15} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
        {a.when}
      </div>
      <div className="min-w-0 text-[13px] text-ink-2">
        <span className="font-semibold text-ink">{nameOf(a.who)}:</span> {a.does}
        {expert && (
          <div className="mt-0.5 text-[12px] text-muted">
            {a.watches?.length ? `Reads ${a.watches.map((w) => `${w} ${WATCHES[w].name.toLowerCase()}`).join(', ')} · ` : ''}
            Tells {a.tells.map((r) => ROLES[r].short).join(', ')} · at most {a.maxPerDay} a day
          </div>
        )}
        {log.length > 0 ? (
          <ul className="mt-2 space-y-1" aria-label="Recent runs">{log.map((run) => <RunLine key={run.id} run={run} />)}</ul>
        ) : (
          <p className="mt-1 text-[12px] text-muted">No runs yet. Start with a dry run.</p>
        )}
      </div>
      <div className="flex flex-col gap-2 lg:items-end">
        <div className="flex flex-wrap gap-1.5 lg:justify-end">
          <Badge tone={s.tone}>{s.label}</Badge>
          <Badge tone={a.mode === 'ask' ? 'person' : 'neutral'}>{MODE_LABEL[a.mode]}</Badge>
        </div>
        <div className="flex flex-wrap gap-2 lg:justify-end">
          <Act allowed={canManage} onClick={go('dry_run')} icon={<FlaskConical size={14} />}>Dry run</Act>
          {state.status === 'on' ? (
            <>
              <Act allowed={canManage} variant="primary" onClick={go('run')} icon={<Play size={14} />}>Run now</Act>
              <Act allowed={canManage} onClick={go('pause')} icon={<Pause size={14} />}>Pause</Act>
            </>
          ) : (
            <Act
              allowed={canManage && state.hasDryRun}
              why={canManage ? 'Do one dry run first.' : undefined}
              variant="primary"
              onClick={go('switch_on')}
              icon={<Power size={14} />}
            >
              {state.status === 'paused' ? 'Switch on again' : 'Switch on'}
            </Act>
          )}
        </div>
      </div>
    </li>
  );
}
