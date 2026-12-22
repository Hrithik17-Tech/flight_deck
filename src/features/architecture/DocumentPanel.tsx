import { CheckCircle2, Download, FileText, Gavel, Loader2, Lock, PencilLine, ShieldCheck } from 'lucide-react';
import { useMemo, useState } from 'react';
import { approvalFor, DECISION_WORDS } from '../../domain/architecture';
import { parseMarkdown, sectionsOf } from '../../domain/markdown';
import type { ArchApprovalView, ArchDecision, ArchDocument } from '../../integrations/architectureApi';
import { useExpert } from '../../store/hooks';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card, CardHeader } from '../../ui/Card';
import { Field, inputClass } from '../../ui/Controls';
import { cn } from '../../ui/cn';
import { ScrollLink } from '../../ui/ScrollLink';
import { Markdown } from './Markdown';

function download(doc: ArchDocument): void {
  const url = URL.createObjectURL(new Blob([doc.markdown], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = doc.filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/** "62 of 62 standards: 60 met, 2 exceptions with an approver". */
function ComplianceBadge({ doc }: { doc: ArchDocument }) {
  const c = doc.compliance;
  if (!c || c.total === 0) return null;
  const all = c.met + c.exception === c.total;
  return (
    <Badge tone={all ? 'good' : 'warn'} icon={<ShieldCheck size={12} />} data-testid="arch-compliance">
      {all ? `All ${c.total} mandatory standards covered` : `${c.met + c.exception} of ${c.total} standards covered`}
      {c.exception > 0 ? ` · ${c.exception} exception${c.exception === 1 ? '' : 's'}` : ''}
    </Badge>
  );
}

function List({ title, items, empty }: { title: string; items: string[]; empty: string }) {
  return (
    <div>
      <div className="mb-1.5 text-[12px] font-bold uppercase tracking-[0.08em] text-muted">{title}</div>
      {items.length === 0 ? (
        <p className="text-[13px] text-muted">{empty}</p>
      ) : (
        <ul className="space-y-1">
          {items.map((t) => (
            <li key={t} className="flex gap-2 text-[13.5px] text-ink-2">
              <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-good" aria-hidden="true" />
              {t}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The written design: what it decided, what is still open, and the whole document. */
export function DocumentPanel({ doc }: { doc: ArchDocument }) {
  const expert = useExpert();
  const [open, setOpen] = useState(expert);
  const sections = useMemo(() => sectionsOf(parseMarkdown(doc.markdown)), [doc.markdown]);
  return (
    <Card data-testid="arch-document">
      <CardHeader
        icon={<FileText size={18} />}
        eyebrow={`Version ${doc.version}`}
        title={expert ? doc.filename : 'The architecture document'}
        subtitle="Components, tech stack, data model, APIs, security, DPDP Act 2023, NFRs and diagrams, with the decision log."
        actions={<Button size="sm" icon={<Download size={14} />} onClick={() => download(doc)}>Download .md</Button>}
      />
      <div className="mb-4 flex flex-wrap gap-1.5">
        <ComplianceBadge doc={doc} />
        <Badge>{sections.length} sections</Badge>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <List title="Key decisions" items={doc.keyDecisions} empty="None listed." />
        <List title="Still open" items={doc.openQuestions} empty="Nothing left open." />
      </div>
      {!open ? (
        <Button className="mt-5 w-full" onClick={() => setOpen(true)} data-testid="arch-read-doc">Read the whole document</Button>
      ) : (
        <div className="mt-5 border-t border-line pt-4">
          {sections.length > 2 && (
            <nav aria-label="Sections" className="mb-4 flex flex-wrap gap-1.5">
              {sections.map((s) => (
                <ScrollLink key={s.id} targetId={`doc-${s.id}`} className="rounded-full border border-line-2 bg-surface px-2.5 py-0.5 text-[12px] font-semibold text-ink-2 hover:border-accent hover:text-ink">
                  {s.text}
                </ScrollLink>
              ))}
            </nav>
          )}
          <Markdown text={doc.markdown} className="max-w-[90ch]" />
        </div>
      )}
    </Card>
  );
}

interface DecisionPanelProps {
  approval?: ArchApprovalView;
  docVersion: number;
  canDecide: boolean;
  why?: string;
  canRevise: boolean;
  sending: boolean;
  /** Sends the decision for the version on screen (docVersion). */
  onDecide: (d: ArchDecision, comment: string, docVersion: number) => Promise<boolean>;
  onRevise: (text: string) => Promise<boolean>;
}

/**
 * H2, the tech sign-off: the tech lead (or the Head of Technology) approves the design, asks for
 * changes or turns it down. Whoever designed it can also ask the agent for changes before that.
 */
export function DecisionPanel({ approval, docVersion, canDecide, why, canRevise, sending, onDecide, onRevise }: DecisionPanelProps) {
  const [comment, setComment] = useState('');
  const [change, setChange] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const decided = approvalFor(approval, docVersion);

  const press = async (d: ArchDecision) => {
    if (d !== 'approved' && !comment.trim()) {
      setProblem('Say what to change, or why not: the agent and the team read it.');
      return;
    }
    setProblem(null);
    if (await onDecide(d, comment.trim(), docVersion)) setComment('');
  };

  return (
    <Card accent="var(--person)" data-testid="arch-decision">
      <CardHeader icon={<Gavel size={18} />} eyebrow="H2 · Tech sign-off" title="Does this design go ahead?" subtitle="A person decides. In the pilot nothing is built from it until a request is opened for the work." />
      {decided && (
        <div className="mb-4 rounded-xl border border-line bg-surface-2 p-3" data-testid="arch-decided">
          <Badge tone={DECISION_WORDS[decided.decision].tone}>{DECISION_WORDS[decided.decision].label}</Badge>
          <p className="mt-1.5 text-[13.5px] text-ink-2">
            {decided.decidedBy}
            {decided.role ? ` (${decided.role})` : ''}
            {decided.comment ? `: “${decided.comment}”` : ''}
          </p>
        </div>
      )}
      {canDecide ? (
        <div className="space-y-3">
          <Field label="Comment" hint="Needed to ask for changes or turn it down. Sent to the agent and kept with the decision.">
            <textarea className={cn(inputClass, 'min-h-[72px]')} value={comment} maxLength={1000} onChange={(e) => setComment(e.target.value)} />
          </Field>
          {problem && <p className="text-[13px] font-semibold text-bad-ink" role="alert">{problem}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="danger" disabled={sending} onClick={() => void press('rejected')}>Not approved</Button>
            <Button disabled={sending} onClick={() => void press('changes_requested')}>Ask for changes</Button>
            <Button variant="good" disabled={sending} icon={sending ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />} onClick={() => void press('approved')} data-testid="arch-approve">
              Approve the design
            </Button>
          </div>
        </div>
      ) : (
        why && (
          <p className="flex gap-2 text-[13.5px] text-muted" data-testid="arch-decide-why">
            <Lock size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
            {why}
          </p>
        )
      )}
      {canRevise && !canDecide && (
        <div className="mt-4 space-y-2 border-t border-line pt-4">
          <Field label="Change something first" hint="The agent writes a new version; it then waits for the tech lead again.">
            <textarea className={cn(inputClass, 'min-h-[64px]')} value={change} maxLength={4000} onChange={(e) => setChange(e.target.value)} placeholder="eg Add a disaster-recovery plan for exam day" />
          </Field>
          <div className="flex justify-end">
            <Button icon={<PencilLine size={15} />} disabled={sending || change.trim().length < 3} onClick={() => void onRevise(change.trim()).then((ok) => ok && setChange(''))}>
              Ask the agent to change it
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
