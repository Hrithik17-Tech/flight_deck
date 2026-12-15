import { FlaskConical } from 'lucide-react';
import { GROWTH_MANAGERS_TEXT } from '../../domain/radarAutomations';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Tip } from '../../ui/Layout';
import { GrowthAutomationRow } from './GrowthAutomationRow';
import type { GrowthView } from './useGrowthAutomations';

/** The Radar's own automations, separate from Tech's: a summary, "Dry-run all", and one row each. */
export function GrowthAutomations({ view }: { view: GrowthView }) {
  const all = Object.values(view.states);
  const on = all.filter((s) => s.status === 'on').length;
  const paused = all.filter((s) => s.status === 'paused').length;
  const trial = all.length - on - paused;
  const dryAll = (
    <Button size="sm" icon={<FlaskConical size={14} />} onClick={view.dryRunAll} disabled={!view.canManage}>
      Dry-run all
    </Button>
  );
  return (
    <Card data-testid="radar-automations">
      <div className="mb-1 flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 text-[14px] text-ink-2" data-testid="radar-automations-summary">
          <span className="font-semibold text-ink">{view.list.length} Radar automations:</span> {on} on, {trial} in dry run{paused > 0 ? `, ${paused} paused` : ''}.
        </p>
        {view.canManage ? dryAll : <Tip text={GROWTH_MANAGERS_TEXT}>{dryAll}</Tip>}
      </div>
      {!view.canManage && (
        <p className="mb-1 text-[13px] font-semibold text-ink-2" data-testid="radar-automations-note">
          You can look around. {GROWTH_MANAGERS_TEXT} Switch seat at the top to try it.
        </p>
      )}
      <p className="text-[12.5px] text-muted">
        These only feed the Radar; Tech’s automations live on their own screen. A dry run says what it would do and changes nothing. Switch one on after its first dry run. Runs here write to this log only, and no agent contacts anyone outside TLE.
      </p>
      <ul className="mt-2 divide-y divide-line">
        {view.list.map((a) => <GrowthAutomationRow key={a.id} automation={a} state={view.states[a.id]} canManage={view.canManage} act={view.act} />)}
      </ul>
    </Card>
  );
}
