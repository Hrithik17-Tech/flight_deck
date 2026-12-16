import { FlaskConical } from 'lucide-react';
import { GROWTH_MANAGERS_TEXT } from '../../domain/radarAutomations';
import { useExpert } from '../../store/hooks';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Tip } from '../../ui/Layout';
import { AgentsStatusLine } from './AgentStatus';
import { GrowthAutomationRow } from './GrowthAutomationRow';
import type { GrowthView } from './useGrowthAutomations';

/** The Radar's own automations, separate from Tech's: how many are on, and one row each. Expert adds "Test all". */
export function GrowthAutomations({ view }: { view: GrowthView }) {
  const expert = useExpert();
  const all = Object.values(view.states);
  const on = all.filter((s) => s.status === 'on').length;
  const paused = all.filter((s) => s.status === 'paused').length;
  const testAll = (
    <Button size="sm" icon={<FlaskConical size={14} />} onClick={view.testAll} disabled={!view.canManage}>
      Test all
    </Button>
  );
  return (
    <Card data-testid="radar-automations">
      <div className="mb-1 flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 text-[14px] text-ink-2" data-testid="radar-automations-summary">
          <span className="font-semibold text-ink">{on} of {view.list.length} switched on</span>
          {paused > 0 ? `, ${paused} paused` : ''}.
        </p>
        {expert && (view.canManage ? testAll : <Tip text={GROWTH_MANAGERS_TEXT}>{testAll}</Tip>)}
      </div>
      {!view.canManage && (
        <p className="mb-1 text-[13px] font-semibold text-ink-2" data-testid="radar-automations-note">
          You can look around. {GROWTH_MANAGERS_TEXT} Switch seat at the top to try it.
        </p>
      )}
      <p className="text-[12.5px] text-muted">
        Test one to see what it would do; nothing changes. Then switch it on, and pause it any time.
        {expert && ' These only feed the Radar; Tech’s automations live on their own screen. Runs here write to this log only, and no agent contacts anyone outside TLE.'}
      </p>
      <AgentsStatusLine connection={view.agents} expert={expert} />
      <ul className="mt-2 divide-y divide-line">
        {view.list.map((a) => <GrowthAutomationRow key={a.id} automation={a} state={view.states[a.id]} canManage={view.canManage} act={view.act} notes={view.notes} />)}
      </ul>
    </Card>
  );
}
