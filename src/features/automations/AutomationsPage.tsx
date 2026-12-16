import { CirclePause, FlaskConical, Plus, Power, SlidersHorizontal, Zap } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { runsToday } from '../../domain/automations';
import type { Automation } from '../../domain/types';
import { useCan, useNow } from '../../store/hooks';
import { useStore } from '../../store/useStore';
import { Button, LinkButton } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { PageHeader, Section } from '../../ui/Layout';
import { AutomationBuilder } from './AutomationBuilder';
import { AutomationRow } from './AutomationRow';
import { HowItRuns } from './HowItRuns';
import { WhoCanCreate } from './WhoCanCreate';

const ORDER: Record<Automation['status'], number> = { trial: 0, on: 1, paused: 2 };

function Counter({ icon, label, value }: { icon: ReactNode; label: string; value: number }) {
  return (
    <div className="flex items-center gap-2.5 rounded-xl border border-line bg-surface px-3 py-2 shadow-card">
      <span className="text-muted">{icon}</span>
      <span className="font-display text-[20px] font-extrabold leading-none text-ink tabular-nums">{value}</span>
      <span className="text-[12.5px] font-semibold text-muted">{label}</span>
    </div>
  );
}

/** Where people create automations, see who may create which kind, and which agent does the work. */
export function AutomationsPage() {
  const automations = useStore((s) => s.sim.automations);
  const now = useNow();
  const canCreate = useCan('automations.manage');
  const [building, setBuilding] = useState(false);
  const list = useMemo(() => [...automations].sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.createdAt - a.createdAt), [automations]);
  const count = (s: Automation['status']) => automations.filter((a) => a.status === s).length;
  const today = automations.reduce((n, a) => n + runsToday(a, now), 0);
  return (
    <>
      <PageHeader
        eyebrow="Automations"
        icon={<Zap size={14} />}
        title="When this happens, do that"
        lede="A rule a named person writes once. Flight Control watches for the event, the agent that owns the action does it, the right people are told, and the black box keeps every run. Each new one is tested before it goes on."
        actions={canCreate && !building ? <Button variant="primary" icon={<Plus size={16} />} onClick={() => setBuilding(true)}>New automation</Button> : undefined}
      >
        <div className="mt-4 flex flex-wrap gap-2">
          <Counter icon={<Power size={16} />} label="on" value={count('on')} />
          <Counter icon={<FlaskConical size={16} />} label="not on yet" value={count('trial')} />
          <Counter icon={<CirclePause size={16} />} label="paused" value={count('paused')} />
          <Counter icon={<Zap size={16} />} label="runs today" value={today} />
        </div>
      </PageHeader>

      {building && (
        <Section title="New automation" subtitle="Pick when, where and what. The checks on the right are the same ones Flight Control runs.">
          <AutomationBuilder onDone={() => setBuilding(false)} />
        </Section>
      )}

      <Section title="Who does the work" subtitle="Every automation runs the same five steps. People write the rule; agents never write their own.">
        <Card>
          <HowItRuns
            run={{ source: 'the event you picked (a deploy, an alarm, a scan, the clock)', agentId: 'devops', actionLabel: 'the one action you picked', level: 1, mode: 'do_tell', tell: ['developer', 'qa'], undo: 'Its Undo', ownerName: 'The person who wrote it' }}
          />
        </Card>
      </Section>

      <Section title="Automations" subtitle="The ones not on yet first, then the ones that are on. Pause any of them; history is kept.">
        <div className="space-y-3">
          {list.map((a) => <AutomationRow key={a.id} a={a} />)}
        </div>
      </Section>

      <Section title="Who can create what" subtitle="You can only say yes in advance to what your seat could switch on itself. Follows Rules → Who can do what.">
        <WhoCanCreate />
      </Section>

      <Section title="Ready-made fixes" subtitle="Five self-heal switches came with the Blueprint. They live in Controls." detail>
        <Card className="flex flex-wrap items-center gap-3">
          <SlidersHorizontal size={18} className="text-muted" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-[13.5px] text-ink-2">Roll back on a failed smoke test, retry a deploy, draft a fix branch for scan findings and more, as switches per project and environment.</p>
          <LinkButton to="/controls" size="sm">Open Controls</LinkButton>
        </Card>
      </Section>
    </>
  );
}
