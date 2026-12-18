import { useEffect, useState } from 'react';
import { STAGE_LABEL } from '../../../domain/opportunity';
import { loadCaseFile, type CaseFile, type IdeaEvent, type LiveIdea } from '../../../integrations/radarApi';
import { useExpert } from '../../../store/hooks';
import { Drawer } from '../../../ui/Modal';
import { CodeBlock } from '../../../ui/Layout';
import { JOB_INFO } from './liveRadar';
import { RunNote, Stamp } from './RunNote';

type Load = { status: 'loading' } | { status: 'failed'; reason: string } | { status: 'ready'; file: CaseFile };

function eventText(e: IdeaEvent): string {
  if (e.action === 'moved' && e.fromStage && e.toStage) return `Moved from ${STAGE_LABEL[e.fromStage].toLowerCase()} to ${STAGE_LABEL[e.toStage].toLowerCase()}`;
  if (e.action === 'scored') return e.fromStage === 'spotted' ? 'Score set: now scored' : 'Score changed';
  if (e.action === 'created') return `Added as ${STAGE_LABEL[e.toStage ?? 'spotted'].toLowerCase()}`;
  return e.action === 'parked' ? 'Parked for next month' : 'Brought back to the list';
}

interface CaseFileDrawerProps {
  idea: LiveIdea | null;
  /** The card's newest run id: a new run reloads the case file. */
  latestRunId?: string;
  onClose: () => void;
}

/**
 * A card's case file: every agent run on it (with what project memory said and, in Expert view, the
 * exact job the agent got) and every change people made. Read from the server each time it opens.
 */
export function CaseFileDrawer({ idea, latestRunId, onClose }: CaseFileDrawerProps) {
  const expert = useExpert();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const id = idea?.id;
  const version = idea?.version;

  useEffect(() => {
    if (!id) return undefined;
    let alive = true;
    setLoad({ status: 'loading' });
    void loadCaseFile(id).then((r) => {
      if (alive) setLoad(r.ok ? { status: 'ready', file: r.data } : { status: 'failed', reason: r.message });
    });
    return () => {
      alive = false;
    };
  }, [id, version, latestRunId]);

  return (
    <Drawer open={Boolean(idea)} onClose={onClose} width={560} title={idea ? `Case file: ${idea.title}` : ''} subtitle="Agent runs and changes, newest first. Kept on FlightDeck’s server.">
      {load.status === 'loading' && <p className="text-[13px] text-muted" role="status">Loading the case file…</p>}
      {load.status === 'failed' && <p className="text-[13px] text-warn-ink" role="alert">{load.reason}</p>}
      {load.status === 'ready' && (
        <div className="space-y-5" data-testid="case-file">
          <section>
            <h3 className="mb-1 text-[12px] font-bold tracking-[0.08em] text-muted uppercase">Agent runs</h3>
            {load.file.runs.length === 0 && <p className="text-[13px] text-muted">No agent has worked on this card yet.</p>}
            {load.file.runs.map((r) => (
              <div key={r.id} className="border-b border-line/60 pb-3">
                <p className="mt-2 text-[12px] font-semibold text-ink-2">{JOB_INFO[r.job].label}{r.task && expert ? ` · ${r.task}` : ''}</p>
                <RunNote run={r} />
                {expert && r.prompt && (
                  <details className="mt-1.5">
                    <summary className="cursor-pointer text-[12px] font-semibold text-accent">The job the agent got</summary>
                    <CodeBlock code={r.prompt} maxHeight={240} />
                  </details>
                )}
              </div>
            ))}
          </section>
          <section>
            <h3 className="mb-1 text-[12px] font-bold tracking-[0.08em] text-muted uppercase">Changes</h3>
            <ul className="space-y-1 text-[13px] text-ink-2">
              {load.file.events.map((e) => (
                <li key={e.id}>
                  {eventText(e)}
                  <span className="text-[12px] text-faint"> · <Stamp at={e.at} />{e.by ? ` · ${e.by}` : ''}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </Drawer>
  );
}
