import { CalendarClock, FlaskConical, Loader2, Pause, Play, Power, RefreshCw } from 'lucide-react';
import type { AutomationId, AutomationsView, LiveAutomation } from '../../../integrations/radarApi';
import { useExpert } from '../../../store/hooks';
import { Badge, type Tone } from '../../../ui/Badge';
import { Button } from '../../../ui/Button';
import { Card } from '../../../ui/Card';
import { JOB_INFO } from './liveRadar';
import { RunNote, Stamp } from './RunNote';

interface AutomationsPanelProps {
  view: AutomationsView | null;
  /** Why they could not be read; shown with a way to try again. */
  error?: string | null;
  retry?: () => void;
  busy: (id: AutomationId) => boolean;
  press: (id: AutomationId, dry: boolean) => void;
  switchTo: (id: AutomationId, on: boolean) => void;
}

const ROW: Readonly<Record<AutomationId, { job: 'find_signals' | 'build_outside' | 'build_inside'; reads: string; makes: string }>> = {
  news_signals: { job: 'find_signals', reads: 'Reads: public news (Google News) for policy, tenders, competitors, employers, universities and the PW group.', makes: 'signals' },
  outside_cards: { job: 'build_outside', reads: 'Reads: outside signals no card uses yet, from the News Scout or added by hand.', makes: 'cards' },
  inside_cards: { job: 'build_inside', reads: 'Reads: what the team’s project memory finds in TLE’s apps (alumni, trainers portal).', makes: 'cards' },
};

type Stage = 'untested' | 'tested' | 'on';
const STAGE: Readonly<Record<Stage, { label: string; tone: Tone }>> = {
  untested: { label: 'Not tested yet', tone: 'neutral' },
  tested: { label: 'Tested, off', tone: 'warn' },
  on: { label: 'On', tone: 'good' },
};
const stageOf = (a: LiveAutomation): Stage => (a.enabled ? 'on' : a.testedAt !== undefined ? 'tested' : 'untested');

function AutomationRow({ a, busy, press, switchTo, scheduleWhen }: { a: LiveAutomation; busy: boolean; press: AutomationsPanelProps['press']; switchTo: AutomationsPanelProps['switchTo']; scheduleWhen: string | null }) {
  const expert = useExpert();
  const stage = stageOf(a);
  const row = ROW[a.id];
  const capped = a.realRunsToday >= a.maxRealRunsPerDay;
  const spin = <Loader2 size={14} className="animate-spin" />;
  return (
    <Card className="flex flex-col" data-testid="radar-automation" data-automation={a.id} data-stage={stage}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-display text-[15.5px] font-bold text-ink">{JOB_INFO[row.job].label}</h3>
        <Badge tone={STAGE[stage].tone}>{STAGE[stage].label}</Badge>
      </div>
      <p className="mt-1 text-[13px] text-ink-2">{JOB_INFO[row.job].does}</p>
      <p className="mt-1 text-[12.5px] text-muted">{row.reads}</p>
      <p className="mt-1 text-[12.5px] text-muted">
        {row.makes === 'cards' ? `Makes at most ${a.maxCardsPerRun} cards a run, as spotted.` : `Saves at most ${a.maxCardsPerRun} signals a run.`} {stage === 'on' ? (scheduleWhen ? `Runs ${scheduleWhen}.` : 'Runs when you press Run now (the daily schedule is not set up).') : 'Test it first: a test builds nothing.'}
        {expert ? ` Today: ${a.realRunsToday} of ${a.maxRealRunsPerDay} runs, ${a.testsToday} of ${a.maxTestsPerDay} tests.` : ''}
      </p>
      {a.lastRun && (
        <div className="mt-1" data-testid="automation-last-run">
          <p className="mt-2 text-[12px] font-semibold text-muted">
            Last {a.lastRun.dry ? 'test' : 'run'} <Stamp at={a.lastRun.at} />
          </p>
          <RunNote run={a.lastRun} compact />
        </div>
      )}
      <div className="mt-auto flex flex-wrap gap-2 pt-4">
        <Button size="sm" variant={stage === 'untested' ? 'primary' : 'secondary'} icon={busy ? spin : <FlaskConical size={14} />} disabled={busy} onClick={() => press(a.id, true)}>
          Test it
        </Button>
        {stage !== 'untested' && (
          <Button size="sm" variant={stage === 'tested' ? 'primary' : 'secondary'} icon={busy ? spin : <Play size={14} />} disabled={busy || capped} title={capped ? 'It has made its runs for today.' : undefined} onClick={() => press(a.id, false)}>
            Run now
          </Button>
        )}
        {stage === 'tested' && (
          <Button size="sm" icon={<Power size={14} />} disabled={busy} onClick={() => switchTo(a.id, true)}>
            Switch on
          </Button>
        )}
        {stage === 'on' && (
          <Button size="sm" icon={<Pause size={14} />} disabled={busy} onClick={() => switchTo(a.id, false)}>
            Pause
          </Button>
        )}
      </div>
      {busy && <p className="mt-2 text-[12.5px] text-muted" role="status">The Card Builder is working. The inside automation asks project memory first, so it can take a minute.</p>}
    </Card>
  );
}

/**
 * The live Radar's automations: the Card Builder makes spotted cards from outside signals or from what
 * project memory finds in TLE's apps. Test first, then switch on (daily) or run now. People check every card.
 */
export function AutomationsPanel({ view, error, retry, busy, press, switchTo }: AutomationsPanelProps) {
  if (!view && error) {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-xl bg-[color-mix(in_srgb,var(--warn)_12%,transparent)] px-3 py-2.5 text-[13px] text-warn-ink" role="alert" data-testid="radar-automations-failed">
        <span className="min-w-0 flex-1">The automations could not be loaded: {error}</span>
        {retry && <Button size="sm" icon={<RefreshCw size={14} />} onClick={retry}>Try again</Button>}
      </div>
    );
  }
  if (!view) return <p className="text-[13px] text-muted" role="status">Loading the automations…</p>;
  const when = view.schedule.configured ? view.schedule.when : null;
  return (
    <div className="space-y-3" data-testid="radar-automations-live">
      <p className="flex items-start gap-1.5 text-[13px] text-muted" data-testid="radar-schedule">
        <CalendarClock size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
        {when
          ? `Switched-on automations run ${when}, and any time you press Run now.`
          : 'The daily schedule is not set up yet: automations run when you press Run now. To run daily, set RADAR_CRON_TOKEN on Render and in GitHub (see the API’s README).'}
      </p>
      <p className="text-[13px] text-ink-2">
        Switched on, they run in this order each morning: find signals in the news, turn new signals into cards, then build cards from inside TLE.
      </p>
      <div className="grid gap-4 lg:grid-cols-3">
        {view.automations.map((a) => (
          <AutomationRow key={a.id} a={a} busy={busy(a.id)} press={press} switchTo={switchTo} scheduleWhen={when} />
        ))}
      </div>
    </div>
  );
}
