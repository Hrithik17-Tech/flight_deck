import { BookMarked, Bot, Loader2, Play, Power, PowerOff } from 'lucide-react';
import { Link } from 'react-router-dom';
import { OPPORTUNITY_RADAR_CONTEXT_PATH } from '../../../domain/screens';
import type { LiveRun } from '../../../integrations/radarApi';
import { Badge } from '../../../ui/Badge';
import { Button } from '../../../ui/Button';
import { Card } from '../../../ui/Card';
import { Stamp } from './RunNote';
import type { LiveRadar } from './useLiveRadar';

/** What the latest real run of each automation found, added up. */
function lastRunSummary(runs: readonly (LiveRun | undefined)[]): { at: number; signals: number; ideas: number } | null {
  const real = runs.filter((r): r is LiveRun => Boolean(r) && !r?.dry && r?.status === 'ok');
  if (real.length === 0) return null;
  return {
    at: Math.max(...real.map((r) => r.at)),
    signals: real.reduce((n, r) => n + (r.result?.signals?.length ?? 0), 0),
    ideas: real.reduce((n, r) => n + (r.result?.signals ? 0 : (r.result?.cards.length ?? 0)), 0),
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Simple view's one control for the agents: autopilot on or off, run now, and what the last run found.
 * Behind it are the three automations (news → ideas from news → ideas from TLE's apps), shown in Expert.
 */
export function AutopilotCard({ radar }: { radar: LiveRadar }) {
  const view = radar.automations;
  const list = view?.automations ?? [];
  const on = list.length > 0 && list.every((a) => a.enabled);
  const partly = !on && list.some((a) => a.enabled);
  const busy = radar.autopilot.busy;
  const last = lastRunSummary(list.map((a) => a.lastRun));
  const when = view?.schedule.configured ? `every morning at 7:00 AM IST` : null;

  return (
    <Card className="space-y-3" data-testid="radar-autopilot" data-on={on ? 'yes' : partly ? 'partly' : 'no'}>
      <div className="flex flex-wrap items-center gap-2">
        <Bot size={18} className="text-accent" aria-hidden="true" />
        <h2 className="font-display text-[18px] font-bold text-ink">Autopilot</h2>
        <Badge tone={on ? 'good' : partly ? 'warn' : 'neutral'}>{on ? 'On' : partly ? 'Partly on' : 'Off'}</Badge>
      </div>
      <p className="text-[14px] text-ink-2">
        {on
          ? `The agents look for new work ${when ?? 'whenever you press Run now'}: they read the news, turn what matters into ideas, and look for gaps in TLE’s own apps.`
          : 'Turn it on and, every morning, the agents read the news, turn what matters into ideas, and look for gaps in TLE’s own apps. They only suggest: nothing is built or sent.'}
      </p>
      {last && (
        <p className="text-[13px] text-muted" data-testid="radar-autopilot-last">
          Last run <Stamp at={last.at} />: {plural(last.signals, 'news signal', 'news signals')}, {plural(last.ideas, 'new idea', 'new ideas')}.
        </p>
      )}
      {busy && (
        <p className="flex items-center gap-2 text-[13px] font-semibold text-accent" role="status">
          <Loader2 size={14} className="animate-spin" /> {radar.autopilot.step ?? 'Working'}… this can take a minute or two.
        </p>
      )}
      {!view && !radar.automationsError && <p className="text-[13px] text-muted" role="status">Loading…</p>}
      {!view && radar.automationsError && (
        <p className="text-[13px] text-warn-ink" role="alert">
          Couldn’t load the agents’ settings: {radar.automationsError}{' '}
          <button type="button" className="font-semibold underline" onClick={radar.reloadAutomations}>Try again</button>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {on ? (
          <>
            <Button variant="primary" icon={<Play size={15} />} disabled={busy} onClick={radar.runAll} data-testid="radar-run-all">Run now</Button>
            <Button variant="ghost" icon={<PowerOff size={15} />} disabled={busy} onClick={() => radar.setAutopilot(false)}>Turn off</Button>
          </>
        ) : (
          <>
            <Button variant="primary" icon={<Power size={15} />} disabled={busy || !view} onClick={() => radar.setAutopilot(true)} data-testid="radar-autopilot-on">Turn on autopilot</Button>
            <Button icon={<Play size={15} />} disabled={busy || !view} onClick={radar.runAll} data-testid="radar-run-all">Run once now</Button>
          </>
        )}
      </div>
      <p className="flex items-center gap-1.5 border-t border-line pt-3 text-[13px] text-muted">
        <BookMarked size={14} aria-hidden="true" /> The agents judge better when they know the business.{' '}
        <Link to={OPPORTUNITY_RADAR_CONTEXT_PATH} className="font-semibold text-accent hover:underline">Teach them</Link>
      </p>
    </Card>
  );
}
