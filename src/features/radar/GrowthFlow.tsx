import { Bot, ChevronRight, RefreshCw, Users, Workflow } from 'lucide-react';
import { Fragment } from 'react';
import { GROWTH_AUTOMATIONS, GROWTH_CREW, type GrowthMember } from '../../data/growthCrew';
import type { GrowthStates } from '../../domain/radarAutomations';
import { useExpert } from '../../store/hooks';
import { Card } from '../../ui/Card';

/** Who works on growth, in the order a signal travels: agents watch, score and draft; people decide. */

const STEPS = GROWTH_CREW.filter((m) => m.step);
const HUB = GROWTH_CREW.find((m) => m.kind === 'rules');

/** "Every day, 7 AM +2 more · 1 on", or undefined for a step with no automation (people decide by hand). */
function schedule(id: GrowthMember['id'], states: GrowthStates | undefined): string | undefined {
  const own = GROWTH_AUTOMATIONS.filter((a) => a.who === id);
  if (own.length === 0) return undefined;
  const when = own.length === 1 ? own[0].when : `${own[0].when} +${own.length - 1} more`;
  if (!states) return when;
  const on = own.filter((a) => states[a.id]?.status === 'on').length;
  return `${when} · ${on > 0 ? `${on} on` : 'not on yet'}`;
}

function Node({ member, n, states }: { member: GrowthMember; n: number; states?: GrowthStates }) {
  const expert = useExpert();
  const person = member.kind === 'people';
  const when = schedule(member.id, states);
  return (
    <li className="min-w-0 flex-1 rounded-2xl border border-line bg-surface px-3.5 py-3 shadow-card" data-testid="growth-node">
      <div className="flex items-center gap-2">
        <span
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
          style={{ background: person ? 'color-mix(in srgb, var(--person) 14%, transparent)' : 'var(--accent-soft)', color: person ? 'var(--person)' : 'var(--accent)' }}
          aria-hidden="true"
        >
          {person ? <Users size={15} /> : <Bot size={15} />}
        </span>
        <span className="text-[11px] font-bold tracking-[0.08em] text-muted uppercase">{n}. {member.step}</span>
      </div>
      <div className="mt-2 text-[14px] font-bold leading-tight text-ink">{member.name}</div>
      {expert && member.sub && <div className="mt-0.5 text-[12px] text-muted">{member.sub}</div>}
      {expert && <p className="mt-1.5 text-[12.5px] text-ink-2">{member.job}</p>}
      <p className="mt-2 flex items-start gap-1.5 text-[12.5px] font-semibold" style={{ color: person ? 'var(--person)' : 'var(--ink-2)' }}>
        <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: 'currentColor' }} aria-hidden="true" />
        {member.may}
      </p>
      {when && <div className="mt-1.5 text-[12px] text-muted">{when}</div>}
    </li>
  );
}

export function GrowthFlow({ states }: { states?: GrowthStates }) {
  return (
    <Card>
      <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 2xl:flex 2xl:items-stretch" aria-label="How a signal becomes new business">
        {STEPS.map((m, i) => (
          <Fragment key={m.id}>
            <Node member={m} n={i + 1} states={states} />
            {i < STEPS.length - 1 && (
              <li className="hidden items-center text-faint 2xl:flex" aria-hidden="true">
                <ChevronRight size={16} />
              </li>
            )}
          </Fragment>
        ))}
      </ol>
      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-[12.5px] text-muted">
        <span className="inline-flex items-center gap-1.5"><RefreshCw size={13} aria-hidden="true" /> Each lesson goes back into the next score.</span>
        {HUB && <span className="inline-flex items-center gap-1.5"><Workflow size={13} aria-hidden="true" /> {HUB.name} moves every card along ({HUB.may.charAt(0).toLowerCase() + HUB.may.slice(1)}).</span>}
      </div>
    </Card>
  );
}
