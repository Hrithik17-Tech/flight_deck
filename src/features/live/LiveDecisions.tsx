import { AlertTriangle, CheckCircle2, FileWarning, Gavel, PencilLine, RotateCcw, ShieldQuestion, XCircle } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { poa } from '../../live/client';
import type { PoaRunDetail, PoaTask } from '../../live/types';
import { useLiveAction } from '../../live/useLive';
import { useExpert } from '../../store/hooks';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card, CardHeader } from '../../ui/Card';
import { cn } from '../../ui/cn';
import { inputClass } from '../../ui/Controls';
import { ReasonModal } from './LiveForms';

/**
 * The decisions POA waits for at its own gates, made here instead of in POA's control room:
 * the parsing check (INTAKE_REVIEW), clarification (Gate A), plan approval (Gate B), blocked tasks and manual checks.
 * Questions from the team pipeline (scope, project, agents) are AskCards; designs are the DesignReview.
 */
export function LiveDecisions({ detail }: { detail: PoaRunDetail }) {
  const r = detail.run;
  const blocks: ReactNode[] = [];
  if (detail.error) blocks.push(<StoppedOnError key="error" detail={detail} />);
  if (r.status === 'INTAKE_REVIEW' && detail.intake_verification) blocks.push(<IntakeReview key="intake" detail={detail} />);
  if (r.status === 'AWAITING_CLARIFICATION' && detail.requirements) blocks.push(<Clarify key="clarify" detail={detail} />);
  if ((r.status === 'AWAITING_PLAN_APPROVAL' || r.status === 'PLAN_INVALID') && detail.plan) blocks.push(<PlanApproval key="plan" detail={detail} />);
  const blocked = detail.tasks.filter((t) => t.state === 'BLOCKED');
  if (r.status === 'NEEDS_ATTENTION' && blocked.length) blocks.push(<BlockedTasks key="blocked" rid={r.id} tasks={blocked} detail={detail} />);
  const manual = detail.tasks.filter((t) => t.state === 'VERIFICATION_PENDING' && t.verification?.status === 'NOT_VERIFIABLE' && t.contract?.type !== 'UI_DESIGN');
  if (manual.length) blocks.push(<ManualChecks key="manual" rid={r.id} tasks={manual} />);
  if (!blocks.length) return null;
  return <div className="mb-8 space-y-4">{blocks}</div>;
}

function Zone({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-2xl border border-line bg-surface-2 p-4">
      <div className="mb-2 text-[13.5px] font-bold text-ink">{title}</div>
      {children}
    </div>
  );
}

function Text({ value, onChange, placeholder, rows = 3, label }: { value: string; onChange: (v: string) => void; placeholder?: string; rows?: number; label: string }) {
  return (
    <textarea aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} rows={rows} placeholder={placeholder} className={cn(inputClass, 'resize-y')} />
  );
}

function StoppedOnError({ detail }: { detail: PoaRunDetail }) {
  const { act, busy } = useLiveAction(detail.run.id);
  return (
    <Card accent="var(--bad)">
      <div className="flex flex-wrap items-start gap-3">
        <AlertTriangle size={18} className="mt-0.5 shrink-0 text-bad" />
        <div className="min-w-0 flex-1">
          <div className="font-display text-[16px] font-bold text-ink">The request stopped on an error</div>
          <p className="text-[13px] text-ink-2">{detail.error}</p>
        </div>
        <Button variant="primary" icon={<RotateCcw size={14} />} disabled={busy} onClick={() => void act(() => poa.resume(detail.run.id), 'POA is trying again')}>
          Retry
        </Button>
      </div>
    </Card>
  );
}

const pct = (v: number | null) => (v == null ? '—' : `${Math.round(v * 100)}%`);

function IntakeReview({ detail }: { detail: PoaRunDetail }) {
  const rid = detail.run.id;
  const { act, busy } = useLiveAction(rid);
  const [reason, setReason] = useState('');
  const [cancel, setCancel] = useState(false);
  const failedDocs = (detail.intake_verification?.documents ?? []).filter((d) => d.verdict === 'FAIL');
  return (
    <Card accent="var(--bad)">
      <CardHeader
        icon={<FileWarning size={17} />}
        eyebrow="Check the files"
        title="POA could not confirm it read your files correctly"
        subtitle="A second reader went over the files and found text that was lost or changed. Nothing has been sent to a model yet."
      />
      <ul className="mb-4 space-y-2">
        {failedDocs.map((d) => (
          <li key={d.document_id} className="rounded-xl border border-line bg-surface-2 px-3 py-2 text-[13px]">
            <div className="flex flex-wrap items-center gap-2">
              <b className="text-ink">{d.filename}</b>
              <span className="text-muted">read by {d.parser}</span>
              <span className="ml-auto text-ink-2">kept {pct(d.coverage)} · invented none of {pct(d.fidelity)}</span>
            </div>
            <ul className="mt-1 list-disc pl-5 text-ink-2">
              {d.checks.filter((c) => c.status !== 'PASS').map((c) => <li key={c.name}><b>{c.name}</b>: {c.detail}</li>)}
            </ul>
          </li>
        ))}
      </ul>
      <div className="grid gap-3 md:grid-cols-2">
        <Zone title="Continue with what was read">
          <Text label="Why it is safe to continue" value={reason} onChange={setReason} rows={2} placeholder="Why it is safe to continue" />
          <Button
            className="mt-2"
            variant="primary"
            disabled={busy || !reason.trim()}
            onClick={() => void act(() => poa.acceptIntake(rid, reason.trim()), 'Continuing: POA is reading the requirements')}
          >
            Continue
          </Button>
        </Zone>
        <Zone title="Or start again with better files">
          <p className="text-[13px] text-muted">Cancel this request and upload the files again (for example as PDF or DOCX).</p>
          <Button className="mt-2" variant="danger" onClick={() => setCancel(true)}>Cancel and re-upload</Button>
        </Zone>
      </div>
      <CancelModal rid={rid} open={cancel} onClose={() => setCancel(false)} />
    </Card>
  );
}

function Clarify({ detail }: { detail: PoaRunDetail }) {
  const rid = detail.run.id;
  const { act, busy } = useLiveAction(rid);
  const [answers, setAnswers] = useState('');
  const [reason, setReason] = useState('');
  const reasons = detail.requirements?.clarification_reasons ?? [];
  return (
    <Card accent="var(--person)">
      <CardHeader
        icon={<ShieldQuestion size={17} />}
        eyebrow="Before planning"
        title="POA needs a few details from you"
        subtitle="Answer what you can. Your answers become a source POA quotes from, so every requirement stays traceable."
      />
      <ul className="mb-4 list-disc space-y-1 pl-5 text-[14px] text-ink-2">
        {reasons.map((q) => <li key={q}>{q}</li>)}
      </ul>
      <div className="grid gap-3 md:grid-cols-2">
        <Zone title="Answer the questions">
          <Text label="Your answers" value={answers} onChange={setAnswers} rows={4} placeholder={'CON-1: …\nMISS-1: …'} />
          <Button className="mt-2" variant="primary" disabled={busy || !answers.trim()} onClick={() => void act(() => poa.clarify(rid, answers.trim()), 'Answers sent: POA is reading them')}>
            Send answers
          </Button>
        </Zone>
        <Zone title="Or go ahead with assumptions">
          <Text label="Why that is fine" value={reason} onChange={setReason} rows={2} placeholder="e.g. Defaults are fine for the pilot" />
          <p className="mt-1 text-[12px] text-muted">The open questions are written down as assumptions.</p>
          <Button className="mt-2" disabled={busy || !reason.trim()} onClick={() => void act(() => poa.acceptRequirements(rid, reason.trim()), 'Going ahead with written assumptions')}>
            Go ahead anyway
          </Button>
        </Zone>
      </div>
    </Card>
  );
}

function PlanApproval({ detail }: { detail: PoaRunDetail }) {
  const rid = detail.run.id;
  const expert = useExpert();
  const { act, busy } = useLiveAction(rid);
  const [note, setNote] = useState('');
  const [feedback, setFeedback] = useState('');
  const invalid = detail.run.status === 'PLAN_INVALID';
  const plan = detail.plan!;
  const reasons = plan.approval_reasons ?? [];
  const shown = expert ? reasons : reasons.slice(0, 5);
  return (
    <Card accent={invalid ? 'var(--bad)' : 'var(--person)'}>
      <CardHeader
        icon={<Gavel size={17} />}
        eyebrow={expert ? 'Gate B · plan approval' : 'Your yes is needed'}
        title={invalid ? 'The plan failed its checks' : 'The plan is ready: approve it or ask for changes'}
        subtitle={plan.draft.solution.summary}
        actions={<Badge tone="neutral">{plan.draft.tasks.length} tasks</Badge>}
      />
      {shown.length > 0 && (
        <>
          <div className="mb-1 text-[12.5px] font-bold uppercase tracking-[0.06em] text-muted">Why it needs a person</div>
          <ul className="mb-4 list-disc space-y-1 pl-5 text-[13.5px] text-ink-2">
            {shown.map((q) => <li key={q}>{q}</li>)}
            {shown.length < reasons.length && <li className="text-muted">…and {reasons.length - shown.length} more</li>}
          </ul>
        </>
      )}
      <ol className="mb-4 grid gap-1.5 sm:grid-cols-2">
        {plan.draft.tasks.slice(0, expert ? 40 : 8).map((t) => (
          <li key={t.key} className="flex items-baseline gap-2 rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-[13px]">
            {expert && <span className="font-mono text-[11.5px] text-muted">{t.key}</span>}
            <span className="min-w-0 truncate text-ink">{t.title}</span>
          </li>
        ))}
      </ol>
      <div className="grid gap-3 md:grid-cols-2">
        <Zone title={invalid ? 'Approve despite the issues' : 'Approve'}>
          <input aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" className={inputClass} />
          <p className="mt-1 text-[12px] text-muted">{invalid ? 'You accept the failed checks knowingly; they are recorded.' : 'The work goes to the agents as soon as you approve.'}</p>
          <Button
            className="mt-2"
            variant="good"
            icon={<CheckCircle2 size={15} />}
            disabled={busy}
            onClick={() => void act(() => poa.approvePlan(rid, note.trim(), invalid), invalid ? 'Plan approved despite the issues' : 'Plan approved: the work goes to the agents')}
          >
            {invalid ? 'Approve despite issues' : 'Approve plan'}
          </Button>
        </Zone>
        <Zone title="Ask for changes">
          <Text label="What should change?" value={feedback} onChange={setFeedback} rows={2} placeholder="e.g. Split the report task; tests must cover the March 31 expiry" />
          <p className="mt-1 text-[12px] text-muted">POA plans again with your feedback.</p>
          <Button
            className="mt-2"
            icon={<PencilLine size={15} />}
            disabled={busy || !feedback.trim()}
            onClick={() => void act(() => poa.rejectPlan(rid, feedback.trim()), 'Sent back: POA is planning again')}
          >
            Ask for changes
          </Button>
        </Zone>
      </div>
    </Card>
  );
}

function lastReason(detail: PoaRunDetail, key: string): string {
  const f = detail.failures.filter((x) => x.task_key === key).pop();
  if (!f) return '';
  const why = (f.detail || '').split(';')[0].slice(0, 160);
  return `${f.action}${why ? ` · last error: ${why}` : ''}`;
}

function BlockedTasks({ rid, tasks, detail }: { rid: string; tasks: PoaTask[]; detail: PoaRunDetail }) {
  const { act, busy } = useLiveAction(rid);
  const [pending, setPending] = useState<{ key: string; action: 'retry' | 'cancel' } | null>(null);
  return (
    <Card accent="var(--bad)">
      <CardHeader icon={<XCircle size={17} />} eyebrow="Stuck work" title="Blocked tasks need a decision" subtitle="Try again with the feedback from earlier attempts, or stop the task." />
      <ul className="space-y-2">
        {tasks.map((t) => (
          <li key={t.key} className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface-2 px-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="text-[14px] font-semibold text-ink"><span className="font-mono text-[12px] text-muted">{t.key}</span> {t.contract?.title}</div>
              <div className="text-[12.5px] text-muted">{lastReason(detail, t.key)}</div>
            </div>
            <Button size="sm" onClick={() => setPending({ key: t.key, action: 'retry' })}>Retry</Button>
            <Button size="sm" variant="danger" onClick={() => setPending({ key: t.key, action: 'cancel' })}>Cancel task</Button>
          </li>
        ))}
      </ul>
      <ReasonModal
        open={!!pending}
        onClose={() => setPending(null)}
        title={pending?.action === 'retry' ? `Retry ${pending.key}` : `Cancel ${pending?.key ?? ''}`}
        lead={pending?.action === 'retry' ? 'The task is sent again with the feedback from earlier attempts.' : 'Tasks that depend on it will not run.'}
        confirm={pending?.action === 'retry' ? 'Retry' : 'Cancel task'}
        danger={pending?.action === 'cancel'}
        busy={busy}
        onSubmit={(reason) => act(() => poa.task(rid, pending!.key, pending!.action, reason), `${pending!.key}: ${pending!.action === 'retry' ? 'sent again' : 'cancelled'}`)}
      />
    </Card>
  );
}

function ManualChecks({ rid, tasks }: { rid: string; tasks: PoaTask[] }) {
  const { act, busy } = useLiveAction(rid);
  const [key, setKey] = useState<string | null>(null);
  return (
    <Card accent="var(--person)">
      <CardHeader icon={<CheckCircle2 size={17} />} eyebrow="Check it yourself" title="POA could not check these automatically" subtitle="Look at the result, then mark it as checked. Your name is recorded with it." />
      <ul className="space-y-2">
        {tasks.map((t) => (
          <li key={t.key} className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface-2 px-3 py-2">
            <div className="min-w-0 flex-1 text-[14px] font-semibold text-ink"><span className="font-mono text-[12px] text-muted">{t.key}</span> {t.contract?.title}</div>
            <Button size="sm" variant="primary" onClick={() => setKey(t.key)}>Mark as checked…</Button>
          </li>
        ))}
      </ul>
      <ReasonModal
        open={!!key}
        onClose={() => setKey(null)}
        title={`Mark ${key ?? ''} as checked`}
        lead="Record that you checked the result yourself."
        label="What you checked"
        confirm="Mark as checked"
        busy={busy}
        onSubmit={(reason) => act(() => poa.task(rid, key!, 'accept', reason), `${key}: marked as checked`)}
      />
    </Card>
  );
}

/** Cancel the whole request. POA cancels unfinished work, closes its problems and frees its code; history is kept. */
export function CancelModal({ rid, open, onClose }: { rid: string; open: boolean; onClose: () => void }) {
  const { act, busy } = useLiveAction(rid);
  return (
    <ReasonModal
      open={open}
      onClose={onClose}
      title="Cancel this request?"
      lead="Unfinished work is stopped, the agents are told, its problems are closed and its code is freed. What was finished and the full history are kept. This cannot be undone."
      confirm="Cancel request"
      danger
      busy={busy}
      onSubmit={(reason) => act(() => poa.cancel(rid, reason), 'Request cancelled')}
    />
  );
}

/** A change to what was asked, after work has started: POA pauses, reads it again and proposes a change to the plan. */
export function ChangeRequest({ rid }: { rid: string }) {
  const { act, busy } = useLiveAction(rid);
  const [text, setText] = useState('');
  return (
    <div>
      <Text label="What changed?" value={text} onChange={setText} rows={3} placeholder="e.g. The CSV must also include the department; carry-forward is dropped." />
      <p className="mt-1 text-[12px] text-muted">POA pauses the work, reads the change and proposes a new plan for approval.</p>
      <Button
        className="mt-2"
        variant="primary"
        disabled={busy || !text.trim()}
        onClick={async () => {
          if (await act(() => poa.change(rid, text.trim()), 'Change sent: POA is reading it')) setText('');
        }}
      >
        Send the change
      </Button>
    </div>
  );
}
