import { Hammer, Lightbulb, Scale, Upload } from 'lucide-react';
import { TEAM_BUILDS, TEAM_CONFLICTS, TEAM_DECISIONS, TEAM_PATTERNS } from '../../domain/teamAgents';
import { LinkButton } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { PageHeader, Section } from '../../ui/Layout';
import { ScrollLink } from '../../ui/ScrollLink';
import { BuildCard } from './BuildCard';
import { ConflictList } from './ConflictList';
import { CoverageMatrix } from './CoverageMatrix';
import { StatusBadge } from './StatusBadge';

function Overview() {
  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {TEAM_BUILDS.map((b) => (
        <li key={b.id}>
          <ScrollLink targetId={`build-${b.id}`} className="block h-full w-full rounded-2xl border border-line bg-surface p-4 shadow-card transition-transform hover:-translate-y-0.5">
            <StatusBadge status={b.status} plain />
            <div className="mt-2 font-display text-[16px] font-bold leading-tight text-ink">{b.name}</div>
            <p className="mt-1 line-clamp-3 text-[12.5px] text-muted">{b.what}</p>
          </ScrollLink>
        </li>
      ))}
    </ul>
  );
}

function Patterns() {
  return (
    <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      {TEAM_PATTERNS.map((p) => (
        <li key={p.pattern}>
          <Card className="h-full">
            <Lightbulb size={17} className="text-warn-ink" />
            <div className="mt-2 text-[14px] font-bold text-ink">{p.pattern}</div>
            <div className="text-[12px] font-semibold text-muted">from {p.from}</div>
            <p className="mt-1.5 text-[13px] text-ink-2">{p.adopt}</p>
          </Card>
        </li>
      ))}
    </ul>
  );
}

function Decisions() {
  return (
    <Card padded={false} className="overflow-x-auto">
      <table className="w-full min-w-180 text-left text-[13px]">
        <thead className="bg-surface-2 text-[12px] text-muted">
          <tr>
            <th className="px-4 py-2.5 font-semibold">Decision</th>
            <th className="px-4 py-2.5 font-semibold">Recommended</th>
            <th className="px-4 py-2.5 font-semibold">Who decides</th>
          </tr>
        </thead>
        <tbody>
          {TEAM_DECISIONS.map((d) => (
            <tr key={d.question} className="border-t border-line align-top">
              <td className="px-4 py-2.5 font-semibold text-ink">{d.question}</td>
              <td className="px-4 py-2.5 text-ink-2">{d.recommended}</td>
              <td className="px-4 py-2.5 whitespace-nowrap text-ink-2">{d.owner}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

export function TeamPage() {
  const high = TEAM_CONFLICTS.filter((c) => c.severity === 'high').length;
  return (
    <>
      <PageHeader
        eyebrow="Team agents"
        icon={<Hammer size={14} />}
        title="What our developers built, and where it fits"
        lede="Seven builds from the team’s own agent pages: POA with its UI/UX Design Agent, Coding Agent and Testing Agent, the Architecture Agent, and the Repo Agent Relay’s Context and Build agents. FlightDeck plugs each into the crew, maps its gates onto ours, and lists what the team still has to settle."
        actions={
          <>
            <LinkButton to="/hangar/import" variant="secondary" icon={<Upload size={15} />}>
              Import a POA manifest
            </LinkButton>
            <LinkButton to="/crew" variant="primary">
              See them in the crew
            </LinkButton>
          </>
        }
      />
      <Section title="At a glance" subtitle="Real status today, separate from how the demo shows them running.">
        <Overview />
      </Section>
      <Section detail title="Which roles have a real build behind them" subtitle="The Blueprint’s roles down the side, the team’s builds across the top.">
        <CoverageMatrix />
      </Section>
      <Section title="The builds" subtitle="From each agent’s own page. Open “Runs on, limits and owner decisions” for the technical detail.">
        <div className="space-y-4">
          {TEAM_BUILDS.map((b) => (
            <BuildCard key={b.id} build={b} />
          ))}
        </div>
      </Section>
      <Section
        title={`Conflicts to settle · ${TEAM_CONFLICTS.length}`}
        subtitle={`${high} are high: they would block the pilot, break a jury promise or create a privacy or security risk. Each has FlightDeck’s recommended answer.`}
        actions={<Scale size={18} className="text-muted" />}
      >
        <ConflictList />
      </Section>
      <Section detail title="Patterns worth copying everywhere" subtitle="Good ideas from the team’s builds that FlightDeck applies to every agent.">
        <Patterns />
      </Section>
      <Section title="Decisions for the team" subtitle="With the default FlightDeck uses until someone decides.">
        <Decisions />
      </Section>
    </>
  );
}
