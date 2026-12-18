import type { LiveRun, RunMemory } from '../../../integrations/radarApi';
import { useExpert } from '../../../store/hooks';
import { fmtDayTime, fmtRelative } from '../../../domain/time';
import { agentName, fmtSeconds } from './liveRadar';

/** Real time, not the demo clock: runs happen now, on the server. */
export function Stamp({ at }: { at: number }) {
  return (
    <time className="whitespace-nowrap" title={fmtDayTime(at)} dateTime={new Date(at).toISOString()}>
      {fmtRelative(at, Date.now())}
    </time>
  );
}

/** Whether project memory was checked before the agent got its job, and how far to trust it. */
export function MemoryLine({ memory, alone }: { memory?: RunMemory; alone?: boolean }) {
  const expert = useExpert();
  if (!memory) return null;
  if (!memory.used) {
    return (
      <span className="mt-0.5 block text-[12px] text-warn-ink" data-testid="run-memory">
        {alone ? 'Project memory didn’t answer.' : 'Project memory didn’t answer, so the agent worked from the card alone.'}
        {expert ? ` ${memory.reason}` : ''}
      </span>
    );
  }
  // The guide: rely on answers marked checked; treat unconfirmed ones as a lead to verify.
  const lead = memory.confidence === 'unconfirmed' ? ' Unconfirmed: a lead to check, not a fact.' : '';
  const behind = memory.current === false ? ' The code graph is behind: newer work may be missing.' : '';
  const detail = [memory.verdict && `verdict ${memory.verdict}`, memory.confidence, memory.commit && `graph ${memory.commit}`, ...memory.failed.map((f) => `${f.project} didn’t answer`)]
    .filter(Boolean)
    .join(' · ');
  return (
    <span className="mt-0.5 block text-[12px] text-muted" data-testid="run-memory">
      {alone ? 'From the team’s project memory.' : 'Checked the team’s project memory first.'}
      {lead}
      {behind}
      {expert && detail ? ` (${detail})` : ''}
    </span>
  );
}

/** "Built 2 cards: A, B" (or "Would build" for a test), and what it skipped. */
function resultText(run: LiveRun): string {
  const r = run.result;
  if (!r) return run.reply ?? '';
  if (r.signals) {
    const heads = r.signals.map((s) => s.headline).join('; ');
    const n = r.signals.length;
    return n === 0 ? (r.note ?? 'Nothing in the news mattered enough.') : `${run.dry ? 'Would save' : 'Saved'} ${n} outside ${n === 1 ? 'signal' : 'signals'}: ${heads}.`;
  }
  const titles = r.cards.map((c) => c.title).join('; ');
  const made = r.cards.length === 0 ? (r.note ?? 'Nothing new to add.') : `${run.dry ? 'Would build' : 'Built'} ${r.cards.length} ${r.cards.length === 1 ? 'card' : 'cards'}: ${titles}.`;
  const skipped = r.skipped.length ? ` Skipped ${r.skipped.length}: ${r.skipped.map((x) => `${x.title} (${x.reason})`).join('; ')}.` : '';
  return `${made}${skipped}`;
}

/** Which business context the agent was given (from the Radar's business context page). */
function ContextLine({ run }: { run: LiveRun }) {
  const titles = run.context?.sources.map((s) => s.title) ?? [];
  if (titles.length === 0) return null;
  return (
    <span className="mt-0.5 block text-[12px] text-muted" data-testid="run-context">
      Used business context: {titles.join(', ')}.
    </span>
  );
}

/** One run's answer: the agent's reply, what project memory said, or why it failed. */
export function RunNote({ run, compact }: { run: LiveRun; compact?: boolean }) {
  const expert = useExpert();
  const who = agentName(run.agent);
  const meta = (
    <span className="mt-0.5 block text-[11.5px] text-faint">
      <Stamp at={run.at} />
      {run.by ? ` · asked by ${run.by}` : ''}
      {expert && run.durationMs !== undefined ? ` · ${fmtSeconds(run.durationMs)}` : ''}
    </span>
  );
  if (run.status === 'error') {
    return (
      <div className="mt-2 rounded-lg bg-[color-mix(in_srgb,var(--warn)_12%,transparent)] px-2.5 py-1.5 text-[12.5px] text-warn-ink" data-testid="run-note">
        {who} didn’t answer: {run.error}
        <MemoryLine memory={run.memory} alone={run.job === 'memory'} />
        <ContextLine run={run} />
        {meta}
      </div>
    );
  }
  const text = run.job === 'memory' && run.memory?.used ? run.memory.text : resultText(run);
  return (
    <div className="mt-2 rounded-lg bg-accent-soft px-2.5 py-1.5 text-[12.5px] text-ink-2" data-testid="run-note">
      <span className="font-semibold text-ink">{run.job === 'memory' ? 'Project memory says:' : `${who} says:`}</span>{' '}
      <span className={compact ? 'line-clamp-4' : 'whitespace-pre-line'}>{text}</span>
      <MemoryLine memory={run.memory} alone={run.job === 'memory'} />
      <ContextLine run={run} />
      {meta}
    </div>
  );
}
