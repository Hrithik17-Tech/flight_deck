import { useCallback, useEffect, useRef, useState } from 'react';
import { POLL_MS, retryDelay } from '../../domain/architecture';
import type { ApiResult } from '../../integrations/api';
import { askRevision, decide as decideApi, loadRun, retryRun, sendAnswers, type ArchDecision, type ArchRunView, type GivenAnswer } from '../../integrations/architectureApi';
import { useActions } from '../../store/hooks';

export type RunLoad = { status: 'loading' } | { status: 'failed'; reason: string } | { status: 'ready'; view: ArchRunView };

export interface ArchRunHandle {
  load: RunLoad;
  /** A call this page made is still out (sending answers, a decision…). */
  sending: boolean;
  reload: () => void;
  answer: (answers: GivenAnswer[]) => Promise<boolean>;
  revise: (text: string) => Promise<boolean>;
  retry: () => Promise<boolean>;
  /** The decision for the version the person read; refused if the agent has written a newer one. */
  decide: (decision: ArchDecision, comment: string, docVersion: number) => Promise<boolean>;
}

const agentBusy = (v: ArchRunView): boolean => v.run.status === 'starting' || v.run.status === 'working';
/** No network, a busy or broken server: worth looking again. A 404 or a refusal is not. */
const passing = (status: number): boolean => status === 0 || status === 429 || status >= 500;

/**
 * One design run from FlightDeck's server. While the agent works it looks again every few seconds,
 * and stops when the agent is back. Every change is a server call; the page shows the server's answer.
 */
export function useArchRun(id: string): ArchRunHandle {
  const { toast } = useActions();
  const [load, setLoad] = useState<RunLoad>({ status: 'loading' });
  const [sending, setSending] = useState(false);
  const alive = useRef(true);
  const timer = useRef<number | undefined>(undefined);
  const seq = useRef(0);
  const failures = useRef(0);

  const fetchNow = useCallback(async () => {
    window.clearTimeout(timer.current);
    const mine = ++seq.current;
    const r = await loadRun(id);
    if (!alive.current || mine !== seq.current) return;
    if (!r.ok) {
      // Keep showing the last good view while polling; only a first load shows the failure.
      setLoad((prev) => (prev.status === 'ready' && r.status !== 404 ? prev : { status: 'failed', reason: r.message }));
      // The page says it updates on its own, so a passing failure never ends the polling: it backs off instead.
      if (passing(r.status)) {
        failures.current += 1;
        timer.current = window.setTimeout(() => void fetchNow(), retryDelay(failures.current));
      }
      return;
    }
    failures.current = 0;
    setLoad({ status: 'ready', view: r.data });
    if (agentBusy(r.data)) timer.current = window.setTimeout(() => void fetchNow(), POLL_MS);
  }, [id]);

  useEffect(() => {
    alive.current = true;
    setLoad({ status: 'loading' });
    void fetchNow();
    return () => {
      alive.current = false;
      window.clearTimeout(timer.current);
    };
  }, [fetchNow]);

  /** Sends one call; on success the run is looked at again (and polled while the agent works). */
  const send = useCallback(
    async (
      call: () => Promise<ApiResult<unknown>>,
      failTitle: string,
      okToast?: { title: string; body?: string },
      onConflict?: { code: string; title: string; body: string },
    ): Promise<boolean> => {
      setSending(true);
      const r = await call();
      if (!alive.current) return r.ok;
      setSending(false);
      if (!r.ok) {
        if (onConflict && r.status === 409 && r.code === onConflict.code) toast({ tone: 'warn', title: onConflict.title, body: onConflict.body });
        else toast({ tone: 'bad', title: failTitle, body: r.message });
        if (r.status === 409) void fetchNow();
        return false;
      }
      if (okToast) toast({ tone: 'good', ...okToast });
      void fetchNow();
      return true;
    },
    [fetchNow, toast],
  );

  return {
    load,
    sending,
    reload: () => void fetchNow(),
    answer: (answers) => send(() => sendAnswers(id, answers), 'Your answers were not sent'),
    revise: (text) => send(() => askRevision(id, text), 'The change was not sent', { title: 'Sent to the Architecture Agent', body: 'It writes a new version; this page updates when it is done.' }),
    retry: () => send(() => retryRun(id), 'Could not start the agent again'),
    decide: (decision, comment, docVersion) =>
      send(
        () => decideApi(id, decision, comment, docVersion),
        'Your decision was not saved',
        decision === 'approved'
          ? { title: 'Design signed off (H2)', body: 'Recorded with the Architecture Agent and in the black box.' }
          : decision === 'changes_requested'
            ? { title: 'Changes asked', body: 'The agent is writing a new version. It waits for your decision again.' }
            : { title: 'Design not approved', body: 'Recorded with your reason.' },
        {
          code: 'newer_version',
          title: 'A newer version of this design exists',
          body: `The agent wrote a new version after you opened version ${docVersion}. Nothing was recorded: read the new version, then decide.`,
        },
      ),
  };
}
