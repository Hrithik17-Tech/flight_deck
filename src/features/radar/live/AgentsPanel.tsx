import { Bot, Brain, CircleCheck, CircleAlert, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { checkAgents, RADAR_AGENTS, shortAgentName, type AgentCheck } from '../../../integrations/openWebUI';
import { memoryStatus, type MemoryProject } from '../../../integrations/radarApi';
import type { ApiResult } from '../../../integrations/api';
import { useExpert } from '../../../store/hooks';
import { Badge } from '../../../ui/Badge';
import { Card } from '../../../ui/Card';
import { JOB_INFO } from './liveRadar';

/** What each Radar agent does on the live page, and when. */
const TILE: Readonly<Record<string, { does: string; when: string }>> = {
  'flightdeck-market-scout': { does: JOB_INFO.scan.does, when: 'Outside signals, any time' },
  'flightdeck-fit-size': { does: JOB_INFO.size.does, when: 'Spotted and scored cards' },
  'flightdeck-proposal': { does: JOB_INFO.propose.does, when: 'Scored new business, picked and building cards' },
  'flightdeck-win-loss': { does: JOB_INFO.lesson.does, when: 'Cards in a test, scaled or stopped' },
  'flightdeck-news-scout': {
    does: 'Reads public news for the nine outside watches each morning and keeps the stories that matter for TLE as outside signals.',
    when: 'Radar automations, by hand or daily',
  },
  'flightdeck-card-builder': {
    does: 'Builds new spotted cards: from outside signals no card uses yet, or from what project memory finds in TLE’s own apps. A person checks each one.',
    when: 'Radar automations, by hand or daily',
  },
};
const MEMORY_WHEN = 'Any card, before Fit & Size and Proposal, and for the inside automation';

const STEPS: readonly string[] = [
  'You press a job on a card.',
  'For Fit & Size, Proposal and the inside automation, Flight Control first asks the team’s project memory what TLE’s platform already has.',
  'The agent in Open WebUI gets the card, plus that answer fenced as data.',
  'The reply, what memory said and the exact job are saved in the card’s case file. A person decides.',
];

type Status<T> = { status: 'checking' } | { status: 'done'; result: T };

function projectLine(p: MemoryProject, expert: boolean): string {
  if (!p.ok) return `${p.project}: not answering${expert && p.reason ? ` (${p.reason})` : ''}`;
  const fresh = p.current === false ? 'behind the code' : 'up to date';
  return `${p.project}: ${fresh}${expert && p.commit ? ` (graph ${p.commit})` : ''}`;
}

function StatusRow({ ok, children }: { ok: boolean | null; children: string }) {
  const icon = ok === null ? <Loader2 size={14} className="animate-spin" /> : ok ? <CircleCheck size={14} /> : <CircleAlert size={14} />;
  const tone = ok === null ? 'text-muted' : ok ? 'text-good-ink' : 'text-warn-ink';
  return (
    <p className={`flex items-start gap-1.5 text-[13px] font-semibold ${tone}`}>
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span>{children}</span>
    </p>
  );
}

/**
 * The Radar's four agents and the team's project memory: are they connected, what each does on a
 * card, and which ones check project memory first. Checked once when the page opens.
 */
export function AgentsPanel() {
  const expert = useExpert();
  const [agents, setAgents] = useState<Status<AgentCheck>>({ status: 'checking' });
  const [memory, setMemory] = useState<Status<ApiResult<MemoryProject[]>>>({ status: 'checking' });

  useEffect(() => {
    let alive = true;
    void checkAgents().then((result) => alive && setAgents({ status: 'done', result }));
    void memoryStatus().then((result) => alive && setMemory({ status: 'done', result }));
    return () => {
      alive = false;
    };
  }, []);

  const agentText = (() => {
    if (agents.status === 'checking') return { ok: null, text: 'Checking the agents in Open WebUI…' };
    const r = agents.result;
    if (!r.ok) return { ok: false, text: `Agents not connected: ${r.reason}` };
    if (r.missing.length > 0) return { ok: false, text: `${r.ready.length} of ${RADAR_AGENTS.length} agents ready in Open WebUI. Missing: ${r.missing.join(', ')}.` };
    return { ok: true, text: `All ${RADAR_AGENTS.length} agents ready in TLE’s Open WebUI.` };
  })();

  const memoryText = (() => {
    if (memory.status === 'checking') return { ok: null, text: 'Checking the team’s project memory…' };
    const r = memory.result;
    if (!r.ok) return { ok: false, text: `Project memory not connected: ${r.message}` };
    if (r.data.length === 0) return { ok: false, text: 'Project memory has no projects set up for the Radar.' };
    return { ok: r.data.every((p) => p.ok), text: `Project memory: ${r.data.map((p) => projectLine(p, expert)).join(' · ')}` };
  })();

  return (
    <div className="space-y-4" data-testid="agents-panel">
      <div className="space-y-1">
        <StatusRow ok={agentText.ok}>{agentText.text}</StatusRow>
        <StatusRow ok={memoryText.ok}>{memoryText.text}</StatusRow>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {RADAR_AGENTS.map((a) => {
          const tile = TILE[a.id] ?? { does: '', when: '' };
          return (
            <Card key={a.id} className="flex flex-col" data-testid="agent-tile">
              <div className="flex items-center gap-2">
                <Bot size={16} className="text-accent" aria-hidden="true" />
                <h3 className="font-display text-[15px] font-bold text-ink">{shortAgentName(a)}</h3>
              </div>
              <p className="mt-1 text-[12.5px] text-ink-2">{tile.does}</p>
              <p className="mt-1.5 text-[12px] text-muted">On: {tile.when}</p>
              <div className="mt-auto flex flex-wrap gap-1.5 pt-2">
                {a.memory && <Badge wrap tone="memory" icon={<Brain size={12} />}>Checks project memory first</Badge>}
                {expert && <Badge>{a.baseModel}</Badge>}
              </div>
            </Card>
          );
        })}
        <Card className="flex flex-col" data-testid="agent-tile">
          <div className="flex items-center gap-2">
            <Brain size={16} className="text-accent" aria-hidden="true" />
            <h3 className="font-display text-[15px] font-bold text-ink">Project memory</h3>
          </div>
          <p className="mt-1 text-[12.5px] text-ink-2">The team’s code knowledge graph of TLE’s apps. It says what already exists: screens, APIs, tables. It is not an agent and never writes code.</p>
          <p className="mt-1.5 text-[12px] text-muted">On: {MEMORY_WHEN}</p>
          <div className="mt-auto flex flex-wrap gap-1.5 pt-2">
            <Badge wrap tone="warn">Unconfirmed answers are leads, not facts</Badge>
          </div>
        </Card>
      </div>
      <ol className="grid gap-2 text-[12.5px] text-ink-2 md:grid-cols-4" aria-label="How a run works">
        {STEPS.map((s, i) => (
          <li key={s} className="rounded-xl border border-line bg-surface-2 px-3 py-2">
            <span className="mr-1 font-bold text-accent">{i + 1}.</span>
            {s}
          </li>
        ))}
      </ol>
    </div>
  );
}
