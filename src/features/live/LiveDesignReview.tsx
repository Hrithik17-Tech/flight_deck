import { CheckCircle2, ExternalLink, Lock, Monitor, Palette, PencilLine, Smartphone, Tablet, XCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { poa, poaUrl } from '../../live/client';
import type { PoaDesignTask, PoaDesignVersion } from '../../live/types';
import { useLiveAction } from '../../live/useLive';
import { useExpert } from '../../store/hooks';
import { Badge, type Tone } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { cn } from '../../ui/cn';
import { inputClass, Segmented } from '../../ui/Controls';
import { Section } from '../../ui/Layout';
import { ReasonModal } from './LiveForms';

const VIEWPORTS = { desktop: { w: 1280, label: 'Desktop', icon: Monitor }, tablet: { w: 768, label: 'Tablet', icon: Tablet }, mobile: { w: 390, label: 'Mobile', icon: Smartphone } } as const;
type Viewport = keyof typeof VIEWPORTS;

const SCOPES: [string, string][] = [
  ['auto', 'Let the designer decide'], ['POLISH', 'Polish only (spacing, type, colour)'], ['COMPONENT', 'Change a component'],
  ['WORKFLOW', 'Change the workflow'], ['REDESIGN', 'Redesign this feature'],
];

const VSTATUS: Record<string, { label: string; tone: Tone }> = {
  IN_REVIEW: { label: 'In review', tone: 'person' }, APPROVED: { label: 'Approved', tone: 'good' },
  CHANGES_REQUESTED: { label: 'Changes asked', tone: 'neutral' }, SUPERSEDED: { label: 'Older', tone: 'neutral' },
  CHECKS_FAILED: { label: 'Checks failed', tone: 'bad' }, REJECTED: { label: 'Rejected', tone: 'bad' },
};

const APPROACH: Record<string, Tone> = { REUSE: 'good', EXTEND: 'accent', NEW: 'warn', REDESIGN: 'bad' };

/**
 * The UI/UX Design Agent's work for one request. Nothing is built until a person approves one exact version, so this
 * is a gate like any other: look at the preview, ask for changes, approve or reject.
 * Previews run in a sandboxed frame with simulated data (no allow-same-origin: they cannot reach POA or any backend).
 */
export function LiveDesignReview({ rid, designs }: { rid: string; designs: PoaDesignTask[] }) {
  if (!designs.length) return null;
  const waiting = designs.filter((d) => d.awaiting_review).length;
  return (
    <Section
      title="Screen designs"
      subtitle={waiting ? `${waiting} design${waiting > 1 ? 's' : ''} wait for your review. Nothing is built until you approve one exact version.` : 'Designs from the UI/UX Design Agent, with simulated data.'}
    >
      <div className="space-y-4">
        {designs.map((d) => <DesignTask key={d.task_key} rid={rid} task={d} />)}
      </div>
    </Section>
  );
}

function DesignTask({ rid, task }: { rid: string; task: PoaDesignTask }) {
  const expert = useExpert();
  const vs = task.versions;
  const latest = vs[vs.length - 1];
  const [sel, setSel] = useState<number | null>(null);
  const [vp, setVp] = useState<Viewport>(typeof window !== 'undefined' && window.innerWidth < 700 ? 'mobile' : 'desktop');
  const [state, setState] = useState('default');
  const { act, busy } = useLiveAction(rid);
  const [feedback, setFeedback] = useState('');
  const [scope, setScope] = useState('auto');
  const [regions, setRegions] = useState('');
  const [modal, setModal] = useState<'approve' | 'reject' | null>(null);

  if (!vs.length) {
    const why = task.generating ? 'The design agent is preparing the first version…'
      : task.state === 'BLOCKED' || task.state === 'CANCELLED' ? `This design task is ${task.state.toLowerCase()}.`
      : task.waiting_for?.length ? `Waiting for ${task.waiting_for.map((w) => w.key).join(', ')} before the design can start.`
      : 'Queued: the design agent picks it up next.';
    return (
      <Card>
        <div className="font-display text-[16px] font-bold text-ink">{task.title}</div>
        <p className="mt-1 text-[13.5px] text-muted">{why}</p>
      </Card>
    );
  }

  const n = sel != null && vs.some((v) => v.version === sel) ? sel : latest.version;
  const v = vs.find((x) => x.version === n)!;
  const reviewable = task.awaiting_review && v.version === latest.version;
  const vstat = VSTATUS[v.status] ?? { label: v.status, tone: 'neutral' as Tone };

  return (
    <Card accent={reviewable ? 'var(--person)' : task.approved ? 'var(--good)' : undefined}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface-3 text-ink-2"><Palette size={17} /></div>
        <div className="min-w-0 flex-1">
          <div className="font-display text-[17px] font-bold leading-tight text-ink">
            {expert && <span className="mr-1.5 font-mono text-[13px] text-muted">{task.task_key}</span>}
            {task.title}
          </div>
          <p className="mt-0.5 text-[13px] text-muted">{v.spec.summary.objective}</p>
        </div>
        <Segmented<Viewport>
          label="Screen size"
          size="sm"
          value={vp}
          onChange={setVp}
          options={(Object.keys(VIEWPORTS) as Viewport[]).map((k) => {
            const I = VIEWPORTS[k].icon;
            return { value: k, label: <><I size={13} aria-hidden="true" />{VIEWPORTS[k].label}</>, title: `${VIEWPORTS[k].w}px` };
          })}
        />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Design versions">
        {vs.map((x) => {
          const st = VSTATUS[x.status] ?? { label: x.status, tone: 'neutral' as Tone };
          return (
            <button
              key={x.version}
              type="button"
              aria-pressed={x.version === n}
              onClick={() => setSel(x.version)}
              className={cn('inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-[12.5px] font-semibold', x.version === n ? 'border-accent bg-accent-soft text-ink' : 'border-line bg-surface text-ink-2 hover:bg-surface-2')}
            >
              v{x.version} <Badge tone={st.tone}>{st.label}</Badge>
            </button>
          );
        })}
        {v.spec.states.length > 1 && (
          <label className="ml-auto flex items-center gap-2 text-[12.5px] font-semibold text-ink-2">
            Show
            <select value={state} onChange={(e) => setState(e.target.value)} className={cn(inputClass, 'h-8 w-auto py-0')}>
              {v.spec.states.map((s) => <option key={s.name} value={s.name} title={s.description}>{s.name}</option>)}
            </select>
          </label>
        )}
        <a href={poaUrl(v.preview_url)} target="_blank" rel="noopener noreferrer" className={cn('inline-flex items-center gap-1 text-[12.5px] font-semibold text-accent hover:underline', v.spec.states.length > 1 ? '' : 'ml-auto')}>
          Open full size <ExternalLink size={12} aria-hidden="true" />
        </a>
      </div>

      <div className="mt-3 grid gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(280px,1fr)]">
        <div className="min-w-0">
          <Preview task={task} v={v} width={VIEWPORTS[vp].w} state={state} />
          <Checks v={v} />
        </div>
        <aside className="min-w-0 space-y-4">
          {reviewable ? (
            <>
              <div className="rounded-2xl border border-line bg-surface-2 p-4">
                <div className="mb-2 text-[13.5px] font-bold text-ink">Ask for changes to v{v.version}</div>
                <textarea aria-label="What should change?" value={feedback} onChange={(e) => setFeedback(e.target.value)} rows={3} maxLength={8000} placeholder="e.g. Move the filters above the table and make the table more compact" className={cn(inputClass, 'resize-y')} />
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <select aria-label="How much may change" value={scope} onChange={(e) => setScope(e.target.value)} className={inputClass}>
                    {SCOPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                  <input aria-label="Only change" value={regions} onChange={(e) => setRegions(e.target.value)} placeholder="Only change (optional): filter bar, table" className={inputClass} />
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Button
                    icon={<PencilLine size={14} />}
                    disabled={busy || !feedback.trim()}
                    onClick={async () => {
                      const parts = regions.split(',').map((x) => x.trim()).filter(Boolean);
                      if (await act(() => poa.designFeedback(rid, task.task_key, feedback.trim(), scope, parts), `Feedback on v${v.version} sent`, `The design agent is preparing v${v.version + 1}.`)) {
                        setFeedback('');
                        setRegions('');
                      }
                    }}
                  >
                    Ask for changes
                  </Button>
                  <span className="text-[12px] text-muted">{vs.length} of {task.max_iterations} versions used</span>
                </div>
              </div>
              <div className="rounded-2xl border border-line bg-surface-2 p-4">
                <div className="mb-1 text-[13.5px] font-bold text-ink">Decide</div>
                <p className="text-[12.5px] text-muted">Approval is for v{v.version} exactly{expert ? ` (preview ${v.preview_sha256.slice(0, 12)}…)` : ''}. Any later change needs a new approval.</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button variant="good" icon={<CheckCircle2 size={15} />} onClick={() => setModal('approve')}>Approve v{v.version}</Button>
                  <Button variant="danger" icon={<XCircle size={15} />} onClick={() => setModal('reject')}>Reject design…</Button>
                </div>
              </div>
            </>
          ) : task.approved ? (
            <div className="rounded-2xl border border-line bg-[color-mix(in_srgb,var(--good)_10%,transparent)] p-4 text-[13.5px] text-ink-2">
              <b className="text-ink">v{task.approved.version} approved</b> by {task.approved.by}. It is what the developers and agents build.
            </div>
          ) : task.generating ? (
            <div className="rounded-2xl border border-line bg-accent-soft p-4 text-[13.5px] text-ink-2" role="status">
              <b className="text-ink">Making v{latest.version + 1}…</b> The design agent is working on the feedback; this version stays visible.
            </div>
          ) : task.awaiting_review ? (
            <p className="text-[13px] text-muted">Pick the latest version (v{latest.version}) to review it.</p>
          ) : null}
          <Spec v={v} status={vstat} />
        </aside>
      </div>

      <ReasonModal
        open={modal === 'approve'}
        onClose={() => setModal(null)}
        title={`Approve design v${v.version}?`}
        lead="The developers and agents build exactly this version. A later change needs a new approval."
        label="Note"
        required={false}
        placeholder="e.g. Approved for the pilot"
        confirm={`Approve v${v.version}`}
        busy={busy}
        onSubmit={(note) => act(() => poa.task(rid, task.task_key, 'accept', note || `design v${v.version} approved`), `Design v${v.version} approved`, 'Building it can start.')}
      />
      <ReasonModal
        open={modal === 'reject'}
        onClose={() => setModal(null)}
        title="Reject this design?"
        lead="The design task is stopped, and the screen work that depends on it waits. To try another direction instead, ask for a redesign."
        confirm="Reject design"
        danger
        busy={busy}
        onSubmit={(reason) => act(() => poa.designReject(rid, task.task_key, reason), 'Design rejected')}
      />
    </Card>
  );
}

/** The preview at its real width, scaled to fit the column. */
function Preview({ task, v, width, state }: { task: PoaDesignTask; v: PoaDesignVersion; width: number; state: string }) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const fit = () => setScale(Math.min(1, el.clientWidth / width));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width]);
  // the preview's own bridge shows one of its states (loading, empty, error…) without reloading
  useEffect(() => {
    try {
      frame.current?.contentWindow?.postMessage({ type: 'poa:state', state }, '*');
    } catch {
      /* not loaded yet: sent again on load */
    }
  }, [state]);
  return (
    <div ref={box} className="overflow-hidden rounded-xl border border-line bg-white" style={{ height: 820 * scale }}>
      <iframe
        ref={frame}
        key={`${task.task_key}-${v.version}`}
        title={`Design preview ${task.title}, version ${v.version}, simulated data`}
        src={poaUrl(v.preview_url)}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        loading="lazy"
        onLoad={() => frame.current?.contentWindow?.postMessage({ type: 'poa:state', state }, '*')}
        style={{ width, height: 820, transform: `scale(${scale})`, transformOrigin: '0 0', border: 0 }}
      />
    </div>
  );
}

function Checks({ v }: { v: PoaDesignVersion }) {
  const [open, setOpen] = useState(false);
  const passed = v.checks.filter((c) => c.status === 'PASS').length;
  const warn = v.checks.filter((c) => c.status === 'WARN').length;
  const fail = v.checks.filter((c) => c.status === 'FAIL').length;
  return (
    <div className="mt-2">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="text-[12.5px] font-semibold text-muted hover:text-ink">
        Preview checks: {passed} passed{warn ? ` · ${warn} warning${warn > 1 ? 's' : ''}` : ''}{fail ? ` · ${fail} failed` : ''}{v.regenerations ? ` · fixed automatically ${v.regenerations}×` : ''} · {open ? 'hide' : 'show'}
      </button>
      {open && (
        <ul className="mt-1 space-y-1 text-[12.5px]">
          {v.checks.map((c) => (
            <li key={c.name} className="flex gap-2">
              <span className={cn('font-bold', c.status === 'PASS' ? 'text-good-ink' : c.status === 'FAIL' ? 'text-bad-ink' : 'text-warn-ink')}>{c.status === 'PASS' ? '✓' : c.status === 'FAIL' ? '✕' : '!'}</span>
              <span><b className="text-ink">{c.name.replaceAll('_', ' ')}</b> <span className="text-muted">{c.detail}</span></span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Spec({ v, status }: { v: PoaDesignVersion; status: { label: string; tone: Tone } }) {
  const s = v.spec;
  const locked = new Set(s.locked_decisions);
  const decisions = [...new Set([...s.summary.key_decisions, ...s.locked_decisions])];
  return (
    <div className="space-y-3 text-[13px] text-ink-2">
      <div className="flex items-center gap-2"><b className="text-ink">Version {v.version}</b><Badge tone={status.tone}>{status.label}</Badge></div>
      {v.feedback && <blockquote className="border-l-2 border-line-2 pl-2 text-muted">{v.feedback}</blockquote>}
      {s.changes_from_previous.length > 0 && (
        <div>
          <div className="font-bold text-ink">What changed since v{v.parent_version}</div>
          <ul className="list-disc pl-5">{s.changes_from_previous.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
      )}
      {decisions.length > 0 && (
        <div>
          <div className="font-bold text-ink">Key decisions</div>
          <ul className="list-disc pl-5">
            {decisions.map((x) => <li key={x}>{locked.has(x) && <Lock size={11} className="mr-1 inline text-muted" aria-label="kept in every later version" />}{x}</li>)}
          </ul>
        </div>
      )}
      {(s.summary.user_workflow ?? []).length > 0 && (
        <div>
          <div className="font-bold text-ink">How people use it</div>
          <ol className="list-decimal pl-5">{s.summary.user_workflow!.map((x) => <li key={x}>{x}</li>)}</ol>
        </div>
      )}
      {s.components.length > 0 && (
        <div>
          <div className="font-bold text-ink">Parts of the screen</div>
          <ul className="space-y-1">
            {s.components.map((c) => (
              <li key={c.name}><Badge tone={APPROACH[c.approach] ?? 'neutral'}>{c.approach.toLowerCase()}</Badge> <b className="text-ink">{c.name}</b> <span className="text-muted">{c.proposed_behavior}</span></li>
            ))}
          </ul>
        </div>
      )}
      {(s.limitations ?? []).length > 0 && (
        <div>
          <div className="font-bold text-ink">What the preview cannot show</div>
          <ul className="list-disc pl-5">{s.limitations!.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
      )}
    </div>
  );
}
