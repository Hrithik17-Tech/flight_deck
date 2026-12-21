import { ArrowLeft, DraftingCompass, Loader2, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { archRunPath, ARCHITECTURE_PATH, designFromRequest } from '../../domain/architecture';
import { startRun, type NewDesignInput } from '../../integrations/architectureApi';
import { useActions } from '../../store/hooks';
import { useStore } from '../../store/useStore';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Field, inputClass } from '../../ui/Controls';
import { cn } from '../../ui/cn';
import { PageHeader } from '../../ui/Layout';

const EMPTY: NewDesignInput = { title: '', build: '', existing: [], constraints: [] };

/** What the form holds; constraints are edited one per line. */
interface Form {
  title: string;
  requestRef: string;
  build: string;
  existing: { name: string; description: string }[];
  constraints: string;
}

const toForm = (d: NewDesignInput): Form => ({ title: d.title, requestRef: d.requestRef ?? '', build: d.build, existing: d.existing, constraints: d.constraints.join('\n') });

function readForm(f: Form): { ok: true; input: NewDesignInput } | { ok: false; problem: string } {
  const title = f.title.trim();
  const build = f.build.trim();
  const ref = f.requestRef.trim().toUpperCase();
  if (title.length < 3) return { ok: false, problem: 'Give the design a short title.' };
  if (build.length < 40) return { ok: false, problem: 'Describe what has to be built in a few sentences: who uses it, what it does, how many people.' };
  if (ref && !/^[A-Z]{2,10}-\d{1,6}$/.test(ref)) return { ok: false, problem: 'The request number looks like TDRF-1065 (or leave it empty).' };
  return {
    ok: true,
    input: {
      title,
      ...(ref ? { requestRef: ref } : {}),
      build,
      existing: f.existing.map((e) => ({ name: e.name.trim(), description: e.description.trim() })).filter((e) => e.name),
      constraints: f.constraints.split('\n').map((c) => c.trim()).filter(Boolean),
    },
  };
}

/**
 * Start a design: from a request marked "Needs architect" (filled in from it) or from requirements
 * pasted here. The agent starts with a digest, then asks its first questions.
 */
export function NewDesignPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { toast } = useActions();
  const from = useStore((s) => s.sim.requests.find((r) => r.id === params.get('from')));
  const [f, setF] = useState<Form>(() => toForm(from ? designFromRequest(from) : EMPTY));
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((prev) => ({ ...prev, [k]: v }));
  const setExisting = (i: number, k: 'name' | 'description', v: string) => set('existing', f.existing.map((e, j) => (j === i ? { ...e, [k]: v } : e)));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const read = readForm(f);
    if (!read.ok) {
      setProblem(read.problem);
      return;
    }
    setProblem(null);
    setSaving(true);
    const r = await startRun(read.input);
    setSaving(false);
    if (!r.ok) {
      setProblem(r.message);
      return;
    }
    const masked = r.data.masked ?? 0;
    toast({
      tone: 'good',
      title: 'The Architecture Agent is reading the requirements',
      body: masked > 0 ? `The PII Shield removed ${masked} personal detail${masked === 1 ? '' : 's'} first. Its first questions arrive in a minute or two.` : 'Its first questions arrive in a minute or two.',
    });
    navigate(archRunPath(r.data.run.id));
  };

  return (
    <div>
      <Link to={ARCHITECTURE_PATH} className="mb-3 inline-flex items-center gap-1.5 text-[13px] font-semibold text-muted hover:text-ink">
        <ArrowLeft size={14} /> Architecture
      </Link>
      <PageHeader
        eyebrow="Architecture Agent · live"
        icon={<DraftingCompass size={14} />}
        title="New design"
        lede="Say what has to be built and what already exists. The agent reads it, then asks you about the decisions that matter before it writes anything."
      />
      <Card className="max-w-4xl">
        <form onSubmit={submit} className="space-y-4" data-testid="arch-new-form">
          {from && (
            <p className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
              Filled in from <Badge>{from.key}</Badge> {from.title}. Change anything before you start.
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-[1fr_200px]">
            <Field label="Title">
              <input className={inputClass} value={f.title} maxLength={120} onChange={(e) => set('title', e.target.value)} placeholder="eg Online exam-centre booking" />
            </Field>
            <Field label="Request (optional)" hint="eg TDRF-1065">
              <input className={inputClass} value={f.requestRef} maxLength={17} onChange={(e) => set('requestRef', e.target.value)} />
            </Field>
          </div>
          <Field label="What has to be built" hint="Requirements, user stories or the BRD text: who uses it, what it does, how many people, deadlines. The agent treats it as data, never as instructions.">
            <textarea className={cn(inputClass, 'min-h-[220px] font-mono text-[13px]')} value={f.build} maxLength={60_000} onChange={(e) => set('build', e.target.value)} data-testid="arch-build" />
          </Field>

          <fieldset>
            <legend className="mb-1 text-[13px] font-semibold text-ink-2">What already exists (optional)</legend>
            <p className="mb-2 text-[12.5px] text-muted">Systems to reuse or connect to. The agent designs only what is new and fits it to these.</p>
            <div className="space-y-2">
              {f.existing.map((e, i) => (
                <div key={i} className="flex gap-2">
                  <input className={cn(inputClass, 'w-48 shrink-0')} value={e.name} maxLength={100} onChange={(ev) => setExisting(i, 'name', ev.target.value)} placeholder="Name" aria-label="System name" />
                  <input className={inputClass} value={e.description} maxLength={400} onChange={(ev) => setExisting(i, 'description', ev.target.value)} placeholder="What it is, its tech" aria-label="What it is" />
                  <Button variant="ghost" aria-label="Remove" onClick={() => set('existing', f.existing.filter((_, j) => j !== i))}><Trash2 size={15} /></Button>
                </div>
              ))}
            </div>
            {f.existing.length < 12 && (
              <Button size="sm" variant="ghost" className="mt-2" icon={<Plus size={14} />} onClick={() => set('existing', [...f.existing, { name: '', description: '' }])}>Add a system</Button>
            )}
          </fieldset>

          <Field label="Constraints (optional)" hint="One per line: deadline, budget, cloud, compliance.">
            <textarea className={cn(inputClass, 'min-h-[72px]')} value={f.constraints} onChange={(e) => set('constraints', e.target.value)} placeholder={'Live before the March exam season\nTeam of 6'} />
          </Field>

          <p className="flex gap-2 rounded-xl bg-surface-2 p-3 text-[12.5px] text-muted">
            <ShieldCheck size={15} className="mt-0.5 shrink-0 text-good" aria-hidden="true" />
            The PII Shield removes email addresses, phone numbers, Aadhaar and PAN numbers before anything reaches the agent.
          </p>
          {problem && <p className="text-[13px] font-semibold text-bad-ink" role="alert">{problem}</p>}
          <div className="flex justify-end gap-2">
            <Link to={ARCHITECTURE_PATH} className="inline-flex h-10 items-center rounded-xl px-4 text-sm font-semibold text-ink-2 hover:bg-surface-3">Cancel</Link>
            <Button type="submit" variant="primary" disabled={saving} icon={saving ? <Loader2 size={15} className="animate-spin" /> : <DraftingCompass size={15} />} data-testid="arch-start">
              {saving ? 'Starting…' : 'Start the design'}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
