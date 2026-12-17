import { RADAR_AGENTS, shortAgentName } from '../../integrations/openWebUI';
import { useExpert } from '../../store/hooks';
import type { AgentConnection, AgentNote, MemoryNote } from './useRadarAgents';

/** Under a reply: whether the team's project memory was checked first. Expert adds its verdict and graph commit. */
function MemoryLine({ memory, expert }: { memory?: MemoryNote; expert: boolean }) {
  if (!memory) return null;
  if (!memory.used) {
    return (
      <span className="mt-0.5 block text-[12px] text-warn-ink" data-testid="agent-memory">
        Project memory didn’t answer, so it worked from the card alone.{expert ? ` ${memory.reason}` : ''}
      </span>
    );
  }
  const detail = [memory.verdict && `verdict ${memory.verdict}`, memory.confidence, memory.commit && `graph ${memory.commit}`, memory.current === false && 'graph behind'].filter(Boolean).join(' · ');
  // The guide: rely on answers marked checked; treat unconfirmed ones as a lead to verify.
  const lead = memory.confidence === 'unconfirmed' ? ' Its answer is unconfirmed: a lead to check, not a fact.' : '';
  return (
    <span className="mt-0.5 block text-[12px] text-muted" data-testid="agent-memory">
      Checked the team’s project memory first.{lead}{expert && detail ? ` (${detail})` : ''}
    </span>
  );
}

/** What the run's agent in Open WebUI said: asking, its reply, or why it didn't answer. */
export function AgentNoteLine({ note }: { note?: AgentNote }) {
  const expert = useExpert();
  if (!note) return null;
  if (note.status === 'asking') {
    return (
      <p className="mt-1.5 text-[12.5px] text-muted" role="status">
        {note.memory ? `Checking project memory, then asking ${note.agent} in Open WebUI…` : `Asking ${note.agent} in Open WebUI…`}
      </p>
    );
  }
  if (note.status === 'failed') {
    return (
      <p className="mt-1.5 text-[12.5px] text-warn-ink" role="status">
        {note.agent} didn’t answer: {note.reason}
        <MemoryLine memory={note.memory} expert={expert} />
      </p>
    );
  }
  return (
    <p className="mt-1.5 rounded-lg bg-accent-soft px-2.5 py-1.5 text-[12.5px] text-ink-2" data-testid="agent-reply">
      <span className="font-semibold text-ink">{note.agent} says:</span> {note.text}
      <MemoryLine memory={note.memory} expert={expert} />
    </p>
  );
}

const nameOf = (id: string): string => {
  const agent = RADAR_AGENTS.find((a) => a.id === id);
  return agent ? shortAgentName(agent) : id;
};

/** The walkthrough's crew: the live Radar's Card Builder and News Scout are not part of it. */
const LIVE_ONLY = ['card-builder', 'news-scout'];
const CREW_AGENTS = RADAR_AGENTS.filter((a) => !LIVE_ONLY.includes(a.crewId));
const isCrew = (id: string): boolean => CREW_AGENTS.some((a) => a.id === id);

/** One line: are the walkthrough crew's agents connected in Open WebUI? Expert adds which model each runs on. */
export function AgentsStatusLine({ connection, expert }: { connection: AgentConnection; expert: boolean }) {
  const total = CREW_AGENTS.length;
  let text: string;
  let tone = 'text-muted';
  if (connection.status === 'checking') {
    text = 'Checking the agents in Open WebUI…';
  } else if (!connection.ok) {
    text = expert ? `Agents not connected, so runs show sample text only. ${connection.reason}` : 'Agents not connected, so runs show sample text only.';
  } else if (connection.missing.some(isCrew)) {
    tone = 'text-warn-ink';
    text = `${connection.ready.filter(isCrew).length} of ${total} agents found in Open WebUI. Missing: ${connection.missing.filter(isCrew).map(nameOf).join(', ')}. Run npm run agents:sync on FlightDeck’s API.`;
  } else {
    tone = 'text-good-ink';
    text = expert
      ? `AI steps are done by ${total} agents in Open WebUI: ${CREW_AGENTS.map((a) => `${shortAgentName(a)} (${a.baseModel})`).join(', ')}. Flight Control’s steps use no AI.`
      : `AI steps are done by ${total} agents in Open WebUI. Flight Control’s steps use no AI.`;
  }
  return <p className={`mt-1 text-[12.5px] font-semibold ${tone}`} data-testid="radar-agents-status">{text}</p>;
}
