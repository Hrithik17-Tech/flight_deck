import { CheckCircle2, ExternalLink, MessageCircleQuestion } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { poa } from '../../live/client';
import { ago } from '../../live/mapping';
import type { PoaAsk } from '../../live/types';
import { useLiveAction } from '../../live/useLive';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { cn } from '../../ui/cn';
import { inputClass } from '../../ui/Controls';
import { Modal } from '../../ui/Modal';

/** What each kind of POA question is, in plain words. */
export const ASK_KIND: Record<string, string> = {
  scope: 'What to build',
  project: 'Which project',
  existing: 'Already exists',
  agent_question: 'An agent asks',
  arch_approval: 'Approve the architecture',
  jira_confirm: 'Confirm a Jira ticket',
  test_task: 'Test it with the testing agent',
  arch_question: 'Architecture question',
};

function askHelp(a: PoaAsk): string {
  if (a.kind === 'jira_confirm' && a.meta?.waiting_for === 'project') return 'Write the Jira project key the tickets should go to.';
  if (a.kind === 'jira_confirm' && a.meta?.waiting_for === 'clarification') return 'Answer the Jira agent’s question in your own words.';
  if (a.kind === 'jira_confirm') return 'Read the proposed ticket. Yes creates it in Jira, No skips it, or write a change such as “yes, but priority High”. Only a person’s answer creates a ticket.';
  if (a.kind === 'scope') return 'Tick what to build now. Anything left out is kept as parked and can be started later.';
  if (a.kind === 'existing') return 'Tick only what should still be changed. The rest is kept exactly as it is.';
  if (a.kind === 'project') return 'Pick the project, or describe it if it is not listed.';
  if (a.kind === 'arch_question') return a.meta?.readback ? 'The Architecture agent asks the team to confirm its decisions before it writes the document. Only a person answers this.' : 'Pick the option that fits, or write your own answer. When every question of this round is answered, the answers go to the Architecture agent together.';
  if (a.kind === 'test_task') return 'Test it with the Delulu Testing Agent in Open WebUI, using the request id, ticket and seq above. Its own TESTED or REWORK report closes this; the button only tells the team you have it.';
  return '';
}

const web = (u?: string) => (u && /^https?:\/\//i.test(u) ? u : '');

/**
 * One of POA's questions, answerable here. Looks like a morning-list card: what is asked, why, and one clear button.
 * The answer goes to POA, which checks it is still open and passes it on to whoever asked.
 */
export function AskCard({ ask, showRequest }: { ask: PoaAsk; showRequest?: boolean }) {
  const rid = ask.run_id ?? '';
  const { act, busy } = useLiveAction(rid);
  const [choices, setChoices] = useState<string[]>([]);
  const [text, setText] = useState('');
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [err, setErr] = useState('');
  const opts = ask.options ?? [];
  const scope = ask.kind === 'scope';

  const toggle = (id: string) =>
    setChoices((c) => (ask.multi ? (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]) : [id]));

  const send = async () => {
    setErr('');
    await act(() => poa.answer(rid, ask.id, choices, text.trim()), 'Answer sent to POA', `${ask.title ?? rid}: ${ASK_KIND[ask.kind] ?? ask.kind}`);
  };
  const submit = () => {
    if (!choices.length && !text.trim()) {
      if (!ask.multi) {
        setErr(opts.length ? 'Choose an option first.' : 'Write your answer first.');
        return;
      }
      setConfirmEmpty(true); // ticking nothing is a real answer, but a big one: ask first
      return;
    }
    void send();
  };

  return (
    <li className="relative overflow-hidden rounded-2xl border border-line bg-surface p-4 shadow-card">
      <span className="absolute inset-y-0 left-0 w-1 bg-person" aria-hidden="true" />
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="person" icon={<MessageCircleQuestion size={12} />}>{ASK_KIND[ask.kind] ?? ask.kind}</Badge>
        {!ask.blocking && <Badge tone="neutral">Does not stop the request</Badge>}
        {showRequest && rid && (
          <Link to={`/live/${rid}`} className="text-[12.5px] font-semibold text-ink hover:text-accent">
            {ask.title || rid} <span className="font-mono text-muted">· {rid}</span>
          </Link>
        )}
        <span className="ml-auto text-[12px] text-muted">
          for {ask.meta?.for || ask.requester || 'the requester'} · asked {ago(ask.created_at)}{ask.reminders ? ` · reminded ${ask.reminders}×` : ''}
        </span>
      </div>
      <p className={cn('mt-2 text-[15px] leading-snug text-ink', ask.kind === 'test_task' ? 'whitespace-pre-line font-medium' : 'font-bold')}>{ask.question}</p>
      {askHelp(ask) && <p className="mt-0.5 text-[13px] text-muted">{askHelp(ask)}</p>}

      {ask.kind === 'jira_confirm' && ask.meta?.ticket_preview && (
        <div className="mt-3 rounded-xl border border-line bg-surface-2 px-3 py-2 text-[13.5px]">
          <Badge tone="neutral">{ask.meta.ticket_preview.issue_type || 'Ticket'}</Badge>{' '}
          <b className="text-ink">{ask.meta.ticket_preview.summary}</b>
          {ask.meta.ticket_preview.project_key && <span className="ml-1 font-mono text-[12px] text-muted">{ask.meta.ticket_preview.project_key}</span>}
        </div>
      )}
      {ask.kind === 'arch_approval' && (web(ask.meta?.document) || web(ask.meta?.ui)) && (
        <p className="mt-2 flex flex-wrap gap-3 text-[13px]">
          {web(ask.meta?.document) && <ExtLink href={web(ask.meta?.document)}>Read the architecture</ExtLink>}
          {web(ask.meta?.ui) && <ExtLink href={web(ask.meta?.ui)}>Open it in the Architecture agent</ExtLink>}
        </p>
      )}

      {opts.length > 0 && (
        <div role={ask.multi ? 'group' : 'radiogroup'} aria-label="Choices" className="mt-3 grid gap-2">
          {opts.map((o) => {
            const on = choices.includes(o.id);
            return (
              <button
                key={o.id}
                type="button"
                role={ask.multi ? 'checkbox' : 'radio'}
                aria-checked={on}
                onClick={() => toggle(o.id)}
                className={cn(
                  'flex items-start gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors',
                  on ? 'border-[color-mix(in_srgb,var(--accent)_60%,transparent)] bg-accent-soft' : 'border-line bg-surface hover:border-line-2',
                )}
              >
                <span className={cn('mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center border-2', ask.multi ? 'rounded-md' : 'rounded-full', on ? 'border-accent bg-accent text-white' : 'border-line-2')}>
                  {on && <CheckCircle2 size={12} aria-hidden="true" />}
                </span>
                <span className="min-w-0">
                  <span className="block text-[14px] font-semibold text-ink">
                    {o.label}
                    {o.id !== o.label && !/^\d+$/.test(o.id) && <span className="ml-1.5 font-mono text-[11.5px] font-normal text-muted">{o.id}</span>}
                  </span>
                  {o.detail && <span className="block text-[12.5px] text-muted">{o.detail}</span>}
                </span>
              </button>
            );
          })}
        </div>
      )}
      {ask.multi && opts.length > 2 && (
        <div className="mt-2 flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => setChoices(opts.map((o) => o.id))}>Select all</Button>
          <Button size="sm" variant="ghost" onClick={() => setChoices([])}>Clear</Button>
        </div>
      )}
      {ask.allow_text && (
        <label className="mt-3 block">
          <span className="mb-1 block text-[13px] font-semibold text-ink-2">{opts.length ? 'Or write your answer' : 'Your answer'}</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} className={cn(inputClass, 'resize-y')} />
        </label>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        {err && <span className="mr-auto text-[13px] font-semibold text-bad-ink" role="alert">{err}</span>}
        <Button variant="primary" onClick={submit} disabled={busy}>
          {busy ? 'Sending…' : scope ? 'Confirm what to build' : 'Send answer'}
        </Button>
      </div>

      <ConfirmModal
        open={confirmEmpty}
        onClose={() => setConfirmEmpty(false)}
        title={scope ? 'Build nothing now?' : 'Keep everything as it is?'}
        body={scope ? 'With nothing ticked, the request is cancelled.' : 'Nothing listed here will be changed.'}
        confirm="Yes, continue"
        danger
        onConfirm={async () => {
          setConfirmEmpty(false);
          await send();
        }}
      />
    </li>
  );
}

/** An answered question, for the record. */
export function AnsweredAsk({ ask }: { ask: PoaAsk }) {
  const a = ask.answered;
  if (!a) return null;
  const said = a.choices.map((c) => ask.options.find((o) => o.id === c)?.label ?? c).join(', ') || a.text || 'nothing selected';
  return (
    <li className="rounded-xl border border-line bg-surface-2 px-3 py-2 text-[13px]">
      <span className="font-semibold text-ink">{ASK_KIND[ask.kind] ?? ask.kind}:</span> <span className="text-ink-2">{said}</span>
      <span className="text-muted"> · {a.by}</span>
    </li>
  );
}

export function ExtLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-accent hover:underline">
      {children}
      <ExternalLink size={12} aria-hidden="true" />
    </a>
  );
}

/** A yes/no question before something that cannot be undone. */
export function ConfirmModal({ open, onClose, title, body, confirm, danger, onConfirm }: {
  open: boolean; onClose: () => void; title: string; body: ReactNode; confirm: string; danger?: boolean; onConfirm: () => void | Promise<void>;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={() => void onConfirm()}>{confirm}</Button>
        </>
      }
    >
      <p className="text-[14px] text-ink-2">{body}</p>
    </Modal>
  );
}

/**
 * Ask for a reason (or a note) before sending a decision. POA records it next to the decision, under the signed-in
 * person's name.
 */
export function ReasonModal({ open, onClose, title, lead, label = 'Reason', placeholder, required = true, confirm, danger, busy, onSubmit }: {
  open: boolean; onClose: () => void; title: string; lead?: ReactNode; label?: string; placeholder?: string; required?: boolean;
  confirm: string; danger?: boolean; busy?: boolean; onSubmit: (text: string) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const close = () => {
    setErr('');
    onClose();
  };
  return (
    <Modal
      open={open}
      onClose={close}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            disabled={busy}
            onClick={async () => {
              if (required && !text.trim()) {
                setErr(`${label}: required.`);
                return;
              }
              if (await onSubmit(text.trim())) {
                setText('');
                close();
              }
            }}
          >
            {busy ? 'Sending…' : confirm}
          </Button>
        </>
      }
    >
      {lead && <p className="mb-3 text-[14px] text-ink-2">{lead}</p>}
      <label className="block">
        <span className="mb-1 block text-[13px] font-semibold text-ink-2">{label}{required && <span className="text-bad-ink"> *</span>}</span>
        <textarea autoFocus value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder={placeholder} className={cn(inputClass, 'resize-y')} />
      </label>
      {err && <p className="mt-2 text-[13px] font-semibold text-bad-ink" role="alert">{err}</p>}
    </Modal>
  );
}
