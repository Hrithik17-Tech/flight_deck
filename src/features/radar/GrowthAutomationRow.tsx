import { CalendarClock, FlaskConical, Pause, Play, Power } from 'lucide-react';
import type { ReactNode } from 'react';
import { GROWTH_CREW } from '../../data/growthCrew';
import { WATCHES } from '../../domain/market';
import {
  GROWTH_MANAGERS_TEXT,
  GROWTH_MODE_LABEL,
  GROWTH_STAGE_LABEL,
  growthStage,
  growthTellsText,
  nextGrowthStep,
  type GrowthAction,
  type GrowthAutomation,
  type GrowthStage,
  type GrowthState,
} from '../../domain/radarAutomations';
import { ROLES } from '../../domain/roles';
import { fmtDayTime } from '../../domain/time';
import type { AutomationRun } from '../../domain/types';
import { useExpert } from '../../store/hooks';
import { Badge, type Tone } from '../../ui/Badge';
import { Button, type ButtonVariant } from '../../ui/Button';
import { Tip } from '../../ui/Layout';
import { AgentNoteLine } from './AgentStatus';
import type { AgentNote } from './useRadarAgents';

const STAGE_TONE: Record<GrowthStage, Tone> = { fresh: 'neutral', tested: 'warn', on: 'good', paused: 'neutral' };
const RESULT: Record<AutomationRun['result'], { label: string; tone: Tone }> = {
  would: { label: 'Test', tone: 'warn' },
  done: { label: 'Done', tone: 'good' },
  asked: { label: 'Asked', tone: 'person' },
  skipped: { label: 'Skipped', tone: 'neutral' },
};
const STEP_ICON: Record<GrowthAction['type'], ReactNode> = {
  dry_run: <FlaskConical size={14} />,
  switch_on: <Power size={14} />,
  pause: <Pause size={14} />,
  run: <Play size={14} />,
};
/** Expert view shows this many recent runs; Simple view shows the last one as a sentence. */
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

function RunLine({ run, note }: { run: AutomationRun; note?: AgentNote }) {
  const r = RESULT[run.result];
  return (
    <li className="flex items-start gap-2 text-[12px] text-ink-2">
      <Badge tone={r.tone} className="shrink-0">{r.label}</Badge>
      <span className="min-w-0 flex-1">
        <span className="text-muted">{fmtDayTime(run.at)} · </span>{run.text}
        <AgentNoteLine note={note} />
      </span>
    </li>
  );
}

interface ControlProps {
  state: GrowthState;
  canManage: boolean;
  go: (type: GrowthAction['type']) => () => void;
}

/** Simple view: one button, always the next step (test it, switch on, pause, switch on again). */
function SimpleControls({ state, canManage, go }: ControlProps) {
  const step = nextGrowthStep(state);
  return (
    <Act allowed={canManage} variant={step.type === 'pause' ? 'secondary' : 'primary'} onClick={go(step.type)} icon={STEP_ICON[step.type]}>
      {step.label}
    </Act>
  );
}

/** Expert view: test any time, switch on after a test, run now or pause once on. */
function ExpertControls({ state, canManage, go }: ControlProps) {
  return (
    <>
      <Act allowed={canManage} onClick={go('dry_run')} icon={STEP_ICON.dry_run}>Test</Act>
      {state.status === 'on' ? (
        <>
          <Act allowed={canManage} variant="primary" onClick={go('run')} icon={STEP_ICON.run}>Run now</Act>
          <Act allowed={canManage} onClick={go('pause')} icon={STEP_ICON.pause}>Pause</Act>
        </>
      ) : (
        <Act
          allowed={canManage && state.hasDryRun}
          why={canManage ? 'Test it once first.' : undefined}
          variant="primary"
          onClick={go('switch_on')}
          icon={STEP_ICON.switch_on}
        >
          {state.status === 'paused' ? 'Switch on again' : 'Switch on'}
        </Act>
      )}
    </>
  );
}

function ExpertMeta({ a }: { a: GrowthAutomation }) {
  const reads = a.watches?.length ? `Reads ${a.watches.map((w) => `${w} ${WATCHES[w].name.toLowerCase()}`).join(', ')} · ` : '';
  return <>{reads}Tells {a.tells.map((r) => ROLES[r].short).join(', ')} · at most {a.maxPerDay} a day</>;
}

interface RowProps {
  automation: GrowthAutomation;
  state: GrowthState;
  canManage: boolean;
  act: (action: GrowthAction) => void;
  /** What each run's agent in Open WebUI said, by run id. */
  notes: Readonly<Record<string, AgentNote>>;
}

/** One Radar automation: when, who, what, how it acts; its stage; and its controls and last runs. */
export function GrowthAutomationRow({ automation: a, state, canManage, act, notes }: RowProps) {
  const expert = useExpert();
  const stage = growthStage(state);
  const log = state.runs.slice(0, expert ? LOG_EXPERT : 1);
  const go = (type: GrowthAction['type']) => () => act({ type, id: a.id });
  const controls = { state, canManage, go };
  return (
    <li className="grid gap-x-4 gap-y-2 py-3.5 lg:grid-cols-[12rem_minmax(0,1fr)_auto]" data-testid="growth-automation" data-status={state.status} data-stage={stage}>
      <div className="flex items-start gap-2 text-[13px] font-semibold text-ink">
        <CalendarClock size={15} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
        {a.when}
      </div>
      <div className="min-w-0 text-[13px] text-ink-2">
        <span className="font-semibold text-ink">{nameOf(a.who)}:</span> {a.does}
        <div className="mt-0.5 text-[12px] text-muted">
          {expert ? <ExpertMeta a={a} /> : `${GROWTH_MODE_LABEL[a.mode]} · tells ${growthTellsText(a)}`}
        </div>
        {expert && log.length > 0 && <ul className="mt-2 space-y-1" aria-label="Recent runs">{log.map((run) => <RunLine key={run.id} run={run} note={notes[run.id]} />)}</ul>}
        {expert && log.length === 0 && <p className="mt-1 text-[12px] text-muted">No runs yet. Start with a test.</p>}
        {!expert && log.length > 0 && (
          <>
            <p className="mt-1.5 text-[12.5px] text-ink-2"><span className="sr-only">Last run: </span>{log[0].text}</p>
            <AgentNoteLine note={notes[log[0].id]} />
          </>
        )}
      </div>
      {expert ? (
        <div className="flex flex-col gap-2 lg:items-end">
          <div className="flex flex-wrap gap-1.5 lg:justify-end">
            <Badge tone={STAGE_TONE[stage]}>{GROWTH_STAGE_LABEL[stage]}</Badge>
            <Badge tone={a.mode === 'ask' ? 'person' : 'neutral'}>{GROWTH_MODE_LABEL[a.mode]}</Badge>
          </div>
          <div className="flex flex-wrap gap-2 lg:justify-end">
            <ExpertControls {...controls} />
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 lg:justify-end">
          <Badge tone={STAGE_TONE[stage]}>{GROWTH_STAGE_LABEL[stage]}</Badge>
          <SimpleControls {...controls} />
        </div>
      )}
    </li>
  );
}
