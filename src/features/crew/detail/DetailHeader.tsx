import { ArrowLeft, CircleDashed, DraftingCompass, GitCommitVertical, Pause, Play, RotateCcw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { LaneBadge } from '../../../components/badges';
import { NeedRole } from '../../../components/RoleHints';
import { ARCHITECTURE_PATH } from '../../../domain/architecture';
import { LIFECYCLE } from '../../../domain/crew';
import type { Agent, AgentStatus } from '../../../domain/types';
import { useActions, useCan } from '../../../store/hooks';
import { AgentAvatar } from '../../../ui/Avatar';
import { Badge } from '../../../ui/Badge';
import { Button, LinkButton } from '../../../ui/Button';
import { cn } from '../../../ui/cn';
import { Tip } from '../../../ui/Layout';
import { phaseInfo } from '../crewHelpers';

const STATUS_WORD: Partial<Record<AgentStatus, string>> = {
  live: 'Live',
  paused: 'Paused',
  resting: 'Resting till midnight',
  shadow: 'Shadow run',
  trial: 'On trial',
  draft: 'Draft',
  planned: 'Planned',
  retired: 'Retired',
};

function previousVersion(v: string): string {
  const m = /^v(\d+)\.(\d+)$/.exec(v);
  if (!m) return 'the last version';
  const minor = Number(m[2]);
  return minor > 0 ? `v${m[1]}.${minor - 1}` : `v${Math.max(0, Number(m[1]) - 1)}.9`;
}

function nextVersion(v: string): string {
  const m = /^v(\d+)\.(\d+)$/.exec(v);
  return m ? `v${m[1]}.${Number(m[2]) + 1}` : 'v1.1';
}

/** No agent goes live untested: draft → trial on past requests → shadow → live. */
export function LifecycleStepper({ agent }: { agent: Agent }) {
  const { setAgentStatus } = useActions();
  const canManage = useCan('agents.manage');
  const steps = LIFECYCLE.filter((l) => l.id !== 'retired');
  const current = steps.findIndex((l) => l.id === agent.status);
  const next = current >= 0 ? steps[current + 1] : undefined;
  return (
    <div className="rounded-2xl border border-line bg-surface-2 p-3">
      <div className="mb-2 text-[11px] font-bold uppercase tracking-widest text-faint">Path to live</div>
      <ol className="grid gap-2 sm:grid-cols-4">
        {steps.map((s, i) => {
          const done = current > i;
          const now = current === i;
          return (
            <li key={s.id} className={cn('rounded-xl border p-2.5', now ? 'border-accent bg-accent-soft' : done ? 'border-line bg-surface' : 'border-dashed border-line-2 bg-surface')}>
              <div className="flex items-center gap-1.5 text-[13px] font-bold text-ink">
                <span className={cn('flex h-5 w-5 items-center justify-center rounded-full text-[11px]', done ? 'bg-good text-white' : now ? 'bg-accent text-accent-ink' : 'bg-surface-3 text-muted')}>{i + 1}</span>
                {s.label}
              </div>
              <p className="mt-1 text-[12px] text-muted">{s.plain}</p>
            </li>
          );
        })}
      </ol>
      {next && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {canManage ? (
            <Button size="sm" variant="primary" onClick={() => setAgentStatus(agent.id, next.id)}>
              Move to {next.label}
            </Button>
          ) : (
            <NeedRole permission="agents.manage" why="Only the pipeline owner moves an agent along its path." />
          )}
        </div>
      )}
    </div>
  );
}

export function DetailHeader({ agent }: { agent: Agent }) {
  const { setAgentStatus, updateAgent, toast } = useActions();
  const canPause = useCan('agents.pause');
  const canManage = useCan('agents.manage');
  const mayPause = canPause || canManage;
  const planned = agent.status === 'planned';
  const rollback = () => {
    const prev = previousVersion(agent.version);
    const nv = nextVersion(agent.version);
    updateAgent(agent.id, { model: { ...agent.model } });
    toast({ tone: 'good', title: `Rolled back to ${prev}’s settings`, body: `${agent.name} now runs ${prev}’s prompt, model and tools, saved as ${nv}. Agents are versioned like code, so a bad change is one click to undo.` });
  };
  return (
    <header className="mb-6">
      <Link to="/crew" className="mb-3 inline-flex items-center gap-1.5 text-[13px] font-semibold text-muted hover:text-ink">
        <ArrowLeft size={14} /> Crew
      </Link>
      <div className="flex flex-wrap items-start gap-4">
        <AgentAvatar agent={agent} size="xl" status={planned ? undefined : agent.status} />
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-[clamp(28px,3.4vw,40px)] font-extrabold leading-tight tracking-[-0.02em] text-ink">{agent.name} agent</h1>
          {agent.pitchName && <div className="text-[13px] text-faint">In the Idea Pitch: {agent.pitchName}</div>}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <LaneBadge lane={agent.lane} />
            <Badge tone={agent.status === 'live' ? 'good' : agent.status === 'paused' || agent.status === 'resting' ? 'warn' : 'neutral'} icon={planned ? <CircleDashed size={12} /> : undefined}>
              {STATUS_WORD[agent.status] ?? agent.status}
            </Badge>
            <Badge>
              {phaseInfo(agent.phase).label} · {phaseInfo(agent.phase).when}
            </Badge>
            <Badge icon={<GitCommitVertical size={12} />}>{agent.version}</Badge>
            {agent.source !== 'seed' && <Badge tone="memory">{agent.source === 'imported' ? 'Imported card' : 'Built in the Hangar'}</Badge>}
          </div>
          <p className="mt-3 max-w-[72ch] text-[15px] text-ink-2">{agent.mission}</p>
          {agent.id === 'architecture' && (
            <LinkButton className="mt-3" variant="primary" size="sm" to={ARCHITECTURE_PATH} icon={<DraftingCompass size={14} />} data-testid="arch-open-live">
              Open the live agent
            </LinkButton>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!planned && agent.status !== 'draft' && (
            <Tip text={mayPause ? 'Its jobs wait where they are. Nothing is lost.' : 'Only the pipeline owner, Head of Tech or Security can pause agents.'}>
              <Button
                variant={agent.status === 'paused' ? 'primary' : 'secondary'}
                icon={agent.status === 'paused' ? <Play size={15} /> : <Pause size={15} />}
                disabled={!mayPause}
                onClick={() => setAgentStatus(agent.id, agent.status === 'paused' ? 'live' : 'paused')}
              >
                {agent.status === 'paused' ? 'Resume' : 'Pause'}
              </Button>
            </Tip>
          )}
          {!planned && (
            <Tip text={canManage ? `Restore ${previousVersion(agent.version)} as a new version` : 'Only the pipeline owner can roll an agent back.'}>
              <Button icon={<RotateCcw size={15} />} disabled={!canManage} onClick={rollback}>
                Roll back
              </Button>
            </Tip>
          )}
        </div>
      </div>
      {agent.source !== 'seed' && !planned && (
        <div className="mt-4">
          <LifecycleStepper agent={agent} />
        </div>
      )}
    </header>
  );
}
