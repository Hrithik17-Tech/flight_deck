import type { StatusId, StepId } from '../domain/types';
import { flightdeckStep, JOURNEY, journeyIndex, needsPerson, rightNow, teamIndex, toMillis, type RightNow } from './mapping';
import type { PoaAsk, PoaIncident, PoaRun, PoaSummary } from './types';

export interface LiveRow {
  id: string;
  title: string;
  tdrfId: string;
  requester: string;
  project: string;
  team: boolean;
  poaStatus: string;
  stage: string | null;
  idx: number;
  stepId: StepId;
  status: StatusId;
  journey: number;
  journeyLabel: string;
  now: RightNow;
  problems: number;
  questions: number;
  costUsd: number;
  updatedAt: number;
}

const DONE = new Set(['COMPLETED', 'COMPLETED_WITH_ISSUES', 'CANCELLED']);

/** Every POA request as a board row, newest activity first. Team-pipeline fields come from the flow summary. */
export function liveRows(runs: PoaRun[], summary: PoaSummary | null, asks: PoaAsk[], incidents: PoaIncident[]): LiveRow[] {
  const team = new Map((summary?.runs ?? []).map((r) => [r.id, r]));
  return runs
    .map((r) => {
      const t = team.get(r.id);
      const stage = t?.stage ?? null;
      const myAsks = asks.filter((a) => a.run_id === r.id);
      const myIncidents = incidents.filter((i) => i.run_id === r.id);
      const idx = teamIndex(r.status, stage, myAsks);
      const fd = flightdeckStep(idx, r.status);
      const j = journeyIndex(idx);
      return {
        id: r.id,
        title: r.title,
        tdrfId: t?.tdrf_id ?? '',
        requester: t?.requester ?? '',
        project: t?.project ?? r.project_id,
        team: !!t,
        poaStatus: r.status,
        stage,
        idx,
        stepId: fd.stepId,
        status: fd.status,
        journey: j,
        journeyLabel: JOURNEY[j].label,
        now: rightNow({ status: r.status, stage }, { asks: myAsks, incidents: myIncidents }),
        problems: needsPerson(myIncidents).length,
        questions: myAsks.filter((a) => a.answered == null).length,
        costUsd: r.cost_usd ?? 0,
        updatedAt: toMillis(t?.updated_at ?? r.updated_at),
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export interface LiveCounts {
  inProgress: number;
  withAgents: number;
  waitingForPerson: number;
  problems: number;
}

export function liveCounts(rows: LiveRow[]): LiveCounts {
  const open = rows.filter((r) => !DONE.has(r.poaStatus));
  return {
    inProgress: open.length,
    withAgents: open.filter((r) => r.now.who === 'agent').length,
    waitingForPerson: open.filter((r) => r.now.who === 'person').length,
    problems: rows.reduce((n, r) => n + r.problems, 0),
  };
}

export function isDone(row: Pick<LiveRow, 'poaStatus'>): boolean {
  return DONE.has(row.poaStatus);
}
