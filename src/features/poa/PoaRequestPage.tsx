import { AlertTriangle, ArrowLeft, Bot, ExternalLink, RefreshCw, Send, XCircle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { GivenAnswer } from '../../integrations/architectureApi';
import { answerPoa, cancelPoa, decidePoa, loadPoaRequest, mayStillHappen, type PoaQuestion, type PoaView } from '../../integrations/poaApi';
import { useAuth } from '../../auth/useAuth';
import { useActions, useExpert } from '../../store/hooks';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card, CardHeader } from '../../ui/Card';
import { inputClass } from '../../ui/Controls';
import { cn } from '../../ui/cn';
import { EmptyState, PageHeader, Section } from '../../ui/Layout';
import { Modal } from '../../ui/Modal';
import { QuestionRound } from '../architecture/QuestionRound';
import { archRounds, isArchQuestion, poaAnswers, type PoaArchRound } from './archRound';
import { PoaQuestionCard } from './PoaQuestionCard';
import { HistoryList, Journey, NextUp, Outcome, WaitingOn } from './PoaTracking';
import { agentLabel, decisionLabel, isOver, kindLabel, since, statusLabel, statusTone } from './poaWords';
import { refreshPoaWaiting } from './usePoaWaiting';

/**
 * Each look asks POA's agent (a model call), so the page looks again only once a minute, only while seen, and never
 * once the request is finished (done, live or cancelled): nothing changes there any more.
 */
const REFRESH_MS = 60_000;

type Load = { status: 'loading' } | { status: 'ready'; view: PoaView } | { status: 'failed'; reason: string; code: string };

export function PoaRequestPage() {
  const { id = '' } = useParams();
  const expert = useExpert();
  const me = useAuth((s) => s.user?.displayName ?? '');
  const { toast } = useActions();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  /** Questions this person just answered: hidden until POA's next read, so nobody sends one twice. */
  const [answered, setAnswered] = useState<string[]>([]);
  const busyRef = useRef(false);
  /** The request is finished: no more automatic looks (Refresh still works). */
  const overRef = useRef(false);

  const fetchView = useCallback(async (fresh: boolean) => {
    setRefreshing(true);
    const r = await loadPoaRequest(id, fresh);
    setRefreshing(false);
    if (r.ok) {
      overRef.current = isOver(r.data.view.status);
      setLoad({ status: 'ready', view: r.data.view });
      setAnswered([]);
    }
    else setLoad((cur) => (cur.status === 'ready' && r.status !== 404 ? cur : { status: 'failed', reason: r.message, code: r.code }));
    if (!r.ok && r.status !== 404) toast({ tone: 'warn', title: 'Could not reach FlightDeck just now', body: r.message });
  }, [id, toast]);

  useEffect(() => {
    void fetchView(false);
  }, [fetchView]);

  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === 'visible' && !busyRef.current && !overRef.current) void fetchView(false);
    }, REFRESH_MS);
    return () => clearInterval(t);
  }, [fetchView]);

  /** One write at a time; afterwards POA is read again so the page shows what POA did. */
  const write = async (work: () => Promise<{ ok: boolean; message?: string; code?: string; status?: number }>, done: string, questionId?: string): Promise<boolean> => {
    busyRef.current = true;
    setBusy(true);
    const r = await work();
    busyRef.current = false;
    setBusy(false);
    if (!r.ok && mayStillHappen(r)) {
      // the answer may have reached POA before the time ran out: never say it did not
      toast({ tone: 'info', title: 'Still checking, reload in a minute', body: 'FlightDeck may already have it. Reload in a minute to see whether it went through before sending it again.' });
      void refreshPoaWaiting();
      return false;
    }
    if (!r.ok) {
      toast({ tone: 'warn', title: 'FlightDeck did not take that', body: r.message ?? '' });
      void fetchView(true);
      return false;
    }
    toast({ tone: 'good', title: done, body: 'Sent under your name.' });
    void refreshPoaWaiting();
    if (questionId) setAnswered((cur) => [...cur, questionId]);
    await fetchView(true);
    return true;
  };

  const actions = {
    answer: (q: PoaQuestion, choices: string[], text: string) =>
      write(async () => {
        return answerPoa(id, q.id, choices, text);
      }, `${kindLabel(q.kind)}: answered`, q.id),
    /** A whole round of the Architecture agent's questions: one POA answer per question, in order. */
    round: (r: PoaArchRound, answers: GivenAnswer[]) =>
      write(async () => {
        for (const a of poaAnswers(r, answers)) {
          const res = await answerPoa(id, a.question.id, a.choices, a.text);
          if (!res.ok) return { ...res, message: `${a.question.context.header || a.question.id}: ${res.message}` };
        }
        return { ok: true };
      }, 'Architecture answers sent'),
    decide: (q: PoaQuestion, decision: string, note: string) =>
      write(async () => {
        return decidePoa(id, q.id, decision, note);
      }, `${kindLabel(q.kind)}: ${decisionLabel(decision).toLowerCase()}`, q.id),
  };

  if (load.status === 'loading') {
    return (
      <div className="space-y-4">
        <BackLink />
        <PageHeader eyebrow={<span className="font-mono">{id}</span>} icon={<Send size={14} />} title="Request" />
        <Card><p className="text-[13.5px] text-[var(--muted)]">Finding out where {id} is… (FlightDeck reads the request and its questions; a few seconds)</p></Card>
      </div>
    );
  }
  if (load.status === 'failed') {
    return (
      <div className="space-y-4">
        <BackLink />
        <PageHeader eyebrow={<span className="font-mono">{id}</span>} icon={<Send size={14} />} title="Request" />
        <EmptyState icon={<Send size={20} />} title={load.code === 'not_found' ? 'No such request here' : 'FlightDeck could not be reached'} body={load.reason}
          action={load.code === 'not_found' ? undefined : <Button onClick={() => void fetchView(true)}>Try again</Button>} />
      </div>
    );
  }

  const v = load.view;
  const open = v.questions.filter((q) => !answered.includes(q.id));
  const rounds = archRounds(open);
  const others = open.filter((q) => !isArchQuestion(q));
  const mine = others.filter((q) => q.canAnswer);
  const over = isOver(v.status);

  return (
    <div className="space-y-6">
      <BackLink />
      <PageHeader
        eyebrow={<span className="font-mono">{v.request.requestId}</span>}
        icon={<Send size={14} />}
        title={v.request.title}
        lede={`Asked by ${v.request.askedByName} · ${since(v.request.createdAt)}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone(v.status)} size="md">{statusLabel(v.status)}</Badge>
            <Button variant="ghost" icon={<RefreshCw size={15} className={cn(refreshing && 'animate-spin')} />} disabled={refreshing || busy} onClick={() => void fetchView(true)}>
              {refreshing ? 'Asking FlightDeck…' : 'Refresh'}
            </Button>
            {v.can.cancel && !over && <Button variant="danger" icon={<XCircle size={15} />} disabled={busy} onClick={() => setCancelOpen(true)}>Cancel request</Button>}
          </div>
        }
      />

      <Card>
        <Journey status={v.status} history={v.history} />
      </Card>

      <Outcome status={v.status} history={v.history} />

      <Card>
        <CardHeader eyebrow="Right now" title={v.stage ? (/^[A-Z0-9_]+$/.test(v.stage) ? statusLabel(v.stage) : v.stage) : statusLabel(v.status)} subtitle={shortSummary(v.summary, open.length > 0)} />
        <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-[12.5px] text-[var(--muted)]">
          <span>Checked {since(v.fetchedAt)}</span>
          {v.costUsd > 0 && <span>POA’s AI cost so far: ${v.costUsd.toFixed(2)}</span>}
          {v.liveUrl.startsWith('https://') && <a className="inline-flex items-center gap-1 text-[var(--accent)]" href={v.liveUrl} target="_blank" rel="noreferrer">It’s live <ExternalLink size={12} /></a>}
        </div>
        {v.error && <p className="mt-3 flex items-start gap-2 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-[13px]"><AlertTriangle size={15} className="mt-0.5 text-[var(--warn,#d97706)]" /> {v.error}</p>}
        <WaitingOn questions={open} me={me} />
        <NextUp status={v.status} history={v.history} />
        {busy && <p className="mt-3 text-[12.5px] text-[var(--muted)]">FlightDeck is working on your answer. This can take up to a couple of minutes.</p>}
      </Card>

      {rounds.map((r) => (
        <Section key={r.key} title="The Architecture agent asks" subtitle={r.canAnswer ? 'Your answers go to the agent through FlightDeck, under your name, once the whole round is answered.' : `${r.who} answers these. You can follow them here.`}>
          <div className="space-y-3">
            {r.agentMessage && (
              <Card>
                <CardHeader eyebrow="The agent says" title="" />
                <p className="whitespace-pre-line text-[13.5px] text-ink-2">{r.agentMessage}</p>
              </Card>
            )}
            <QuestionRound round={r.round} roundKey={r.key} disabled={!r.canAnswer || busy} sending={busy} onSend={(answers) => actions.round(r, answers)} />
          </div>
        </Section>
      ))}

      {others.length > 0 ? (
        <Section
          title={mine.length > 0 ? `Waiting for you (${mine.length})` : `Waiting for people (${others.length})`}
          subtitle={mine.length > 0 ? 'Your answer goes straight to FlightDeck, under your name.' : 'Your seat can follow these; the card says who decides.'}
        >
          <div className="space-y-3">
            {[...mine, ...others.filter((q) => !q.canAnswer)].map((q) => <PoaQuestionCard key={q.id} q={q} busy={busy} actions={actions} />)}
          </div>
        </Section>
      ) : (
        !over && rounds.length === 0 && <Card><p className="text-[13.5px] text-[var(--muted)]">Nothing waits for people right now. FlightDeck and the agents are working; this page looks again every minute.</p></Card>
      )}

      {v.problems.length > 0 && (
        <Section title={`Problems FlightDeck is handling (${v.problems.length})`}>
          <Card>
            <ul className="space-y-1.5 text-[13px]">
              {v.problems.map((p, i) => <li key={i} className="flex gap-2"><AlertTriangle size={14} className="mt-0.5 shrink-0 text-[var(--warn,#d97706)]" />{problemText(p)}</li>)}
            </ul>
          </Card>
        </Section>
      )}

      {v.agents.length > 0 && (
        <Section title="The team’s agents" subtitle="What each agent said last.">
          <Card padded={false}>
            <ul className="divide-y divide-[var(--line)]">
              {v.agents.map((a) => (
                <li key={a.agent} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <Bot size={16} className="text-[var(--accent)]" />
                  <span className="w-40 text-[13.5px] font-medium">{agentLabel(a.agent)}</span>
                  <span className="min-w-0 flex-1 text-[12.5px] text-[var(--muted)]">{a.message || '—'}{a.task && expert ? ` · ${a.task}` : ''}</span>
                  {a.state && <Badge tone={a.state === 'done' ? 'good' : a.state === 'error' ? 'bad' : 'accent'}>{a.state.replace(/_/g, ' ')}</Badge>}
                </li>
              ))}
            </ul>
          </Card>
        </Section>
      )}

      <HistoryList history={v.history} />

      {expert && v.trimmed && <p className="text-[12px] text-[var(--muted)]">POA trimmed this view to fit ({v.trimmed}); POA itself has the full detail.</p>}

      <CancelModal open={cancelOpen} busy={busy} onClose={() => setCancelOpen(false)}
        onCancel={async (reason) => {
          const ok = await write(async () => {
            return cancelPoa(id, reason);
          }, `${v.request.requestId} cancelled`);
          if (ok) setCancelOpen(false);
        }} />
    </div>
  );
}

/** POA's summary repeats a waiting question in full; the question is right below, so say it once. */
export function shortSummary(summary: string, questionsBelow: boolean): string | undefined {
  if (!summary) return undefined;
  if (questionsBelow && /^Waiting for (your|an) answer/i.test(summary)) return 'FlightDeck waits for the answer below.';
  return summary.length > 280 ? `${summary.slice(0, 280)}…` : summary;
}

function problemText(p: unknown): string {
  if (typeof p === 'string') return p;
  if (typeof p === 'object' && p !== null) {
    const o = p as Record<string, unknown>;
    return [o.kind, o.agent, o.summary ?? o.message ?? o.detail].filter((x) => typeof x === 'string' && x).join(' · ') || JSON.stringify(p);
  }
  return String(p);
}

function BackLink() {
  return <Link to="/requests" className="inline-flex items-center gap-1 text-[13px] text-[var(--muted)] hover:text-[var(--fg)]"><ArrowLeft size={14} /> All requests</Link>;
}

function CancelModal({ open, busy, onClose, onCancel }: { open: boolean; busy: boolean; onClose: () => void; onCancel: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState('');
  return (
    <Modal open={open} onClose={onClose} title="Cancel this request?" subtitle="FlightDeck stops it and tells the team’s agents. It can’t be undone from here."
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Keep it</Button>
          <Button variant="danger" disabled={busy || reason.trim().length < 3} onClick={() => void onCancel(reason.trim())}>{busy ? 'Cancelling…' : 'Cancel request'}</Button>
        </div>
      }>
      <label className="block text-[13px] font-medium" htmlFor="poa-cancel-reason">Why? (FlightDeck records it with your name)</label>
      <textarea id="poa-cancel-reason" className={cn(inputClass, 'mt-1 min-h-[80px]')} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
    </Modal>
  );
}
