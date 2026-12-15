import { Circle, CircleCheck, CircleDot } from 'lucide-react';
import { Link } from 'react-router-dom';
import { COVERAGE, type Cover, type CoverageRow } from '../../domain/teamAgents';
import { Card } from '../../ui/Card';
import { ScrollLink } from '../../ui/ScrollLink';

const COLUMNS: { key: keyof Pick<CoverageRow, 'poa' | 'uiux' | 'architecture' | 'context' | 'build' | 'coding' | 'testing'>; label: string; build: string }[] = [
  { key: 'poa', label: 'POA', build: 'poa' },
  { key: 'uiux', label: 'UI/UX Design', build: 'uiux-design' },
  { key: 'architecture', label: 'Architecture', build: 'architecture-agent' },
  { key: 'context', label: 'Context Agent', build: 'context-agent' },
  { key: 'build', label: 'Build Agent', build: 'build-agent' },
  { key: 'coding', label: 'Coding Agent', build: 'coding-agent' },
  { key: 'testing', label: 'Testing Agent', build: 'testing-agent' },
];

const CELL: Record<Cover, { icon: typeof Circle; word: string; className: string }> = {
  full: { icon: CircleCheck, word: 'Covers', className: 'text-good-ink' },
  partial: { icon: CircleDot, word: 'Part', className: 'text-warn-ink' },
  none: { icon: Circle, word: '–', className: 'text-faint' },
};

function Cell({ v }: { v: Cover }) {
  const c = CELL[v];
  const I = c.icon;
  return (
    <span className={`inline-flex items-center gap-1 text-[12.5px] font-semibold ${c.className}`}>
      <I size={14} aria-hidden="true" />
      {c.word}
    </span>
  );
}

/** Which Blueprint roles the team's builds already cover, and which are still on paper. */
export function CoverageMatrix() {
  const covered = COVERAGE.filter((r) => COLUMNS.some((c) => r[c.key] !== 'none')).length;
  return (
    <Card padded={false} className="overflow-hidden">
      <div className="border-b border-line px-5 py-3 text-[13px] text-ink-2">
        <b className="text-ink">{covered} of {COVERAGE.length}</b> Blueprint roles have some real build behind them. “Part” means the build does some of the role; FlightDeck’s rules do the rest.
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-215 text-left">
          <thead className="bg-surface-2 text-[12px] text-muted">
            <tr>
              <th className="px-4 py-2.5 font-semibold">Blueprint role</th>
              {COLUMNS.map((c) => (
                <th key={c.key} className="px-3 py-2.5 font-semibold">
                  <ScrollLink targetId={`build-${c.build}`} className="hover:text-ink hover:underline">
                    {c.label}
                  </ScrollLink>
                </th>
              ))}
              <th className="px-4 py-2.5 font-semibold">What that means</th>
            </tr>
          </thead>
          <tbody>
            {COVERAGE.map((r) => (
              <tr key={r.role} className="border-t border-line align-top">
                <td className="px-4 py-2.5 text-[13.5px] font-bold whitespace-nowrap text-ink">
                  {r.agentId ? (
                    <Link to={`/crew/agents/${r.agentId}`} className="hover:underline">
                      {r.role}
                    </Link>
                  ) : (
                    r.role
                  )}
                </td>
                {COLUMNS.map((c) => (
                  <td key={c.key} className="px-3 py-2.5">
                    <Cell v={r[c.key]} />
                  </td>
                ))}
                <td className="px-4 py-2.5 text-[12.5px] text-ink-2">{r.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
