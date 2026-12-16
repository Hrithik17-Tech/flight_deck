import { FlaskConical } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { rupeesShort } from '../../../domain/format';
import { CONFIDENCE, RISK_FACTOR, scoreOpportunity, type ConfidenceBasis, type RiskLevel, type ScoreInputs } from '../../../domain/opportunity';
import type { LiveIdea, LiveRun } from '../../../integrations/radarApi';
import { scoreInputsOf } from '../../../integrations/radarApi';
import { Button } from '../../../ui/Button';
import { Field, inputClass } from '../../../ui/Controls';
import { Modal } from '../../../ui/Modal';
import { RADAR_RATES } from '../rates';
import { readScore, scoreFieldsOf, type ScoreFields } from './liveForms';
import { RunNote } from './RunNote';

interface ScoreModalProps {
  idea: LiveIdea | null;
  /** The newest Fit & Size answer for this card, shown beside the form. */
  sizing?: LiveRun;
  onClose: () => void;
  onSave: (idea: LiveIdea, score: ScoreInputs) => Promise<boolean>;
}

const NUMBER_FIELDS: readonly { key: keyof ScoreFields; label: string; hint?: string }[] = [
  { key: 'extraEnrolmentsPerMonth', label: 'Extra enrolments a month', hint: `${rupeesShort(RADAR_RATES.rupeesPerEnrolment)} each (TLE’s share)` },
  { key: 'hoursSavedPerMonth', label: 'Staff hours saved a month', hint: `${rupeesShort(RADAR_RATES.rupeesPerHour)} an hour` },
  { key: 'buildPeopleDays', label: 'Build people-days' },
  { key: 'weeksToProof', label: 'Weeks to first proof' },
  { key: 'runCostPerYear', label: 'Run cost a year (₹)', hint: 'Agents and cloud' },
];

/** A person sets a card's score. Fit & Size's suggestion sits beside it: the agent suggests, a person decides. */
export function ScoreModal({ idea, sizing, onClose, onSave }: ScoreModalProps) {
  const [f, setF] = useState<ScoreFields | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Filled once per card opened: a board reload (new objects, maybe a new version) never wipes what is typed.
  const ideaId = idea?.id;
  useEffect(() => {
    setF(idea ? scoreFieldsOf(scoreInputsOf(idea)) : null);
    setProblem(null);
  }, [ideaId]);

  if (!idea || !f) return null;
  const read = readScore(f);
  const preview = read.ok ? scoreOpportunity(read.value, RADAR_RATES) : null;
  const set = (k: keyof ScoreFields) => (v: string) => setF((prev) => (prev ? { ...prev, [k]: v } : prev));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!read.ok) {
      setProblem(read.problem);
      return;
    }
    setSaving(true);
    const saved = await onSave(idea, read.value);
    setSaving(false);
    if (saved) onClose();
  };

  return (
    <Modal open onClose={onClose} size="lg" icon={<FlaskConical size={18} className="text-accent" />} title={`Score: ${idea.title}`} subtitle="Your numbers replace any sample. The board ranks cards by net first-year value ÷ weeks to proof.">
      <form onSubmit={submit} className="space-y-4" data-testid="score-form">
        {sizing ? <RunNote run={sizing} /> : <p className="text-[13px] text-muted">No Fit & Size suggestion yet. Close this and press “Size it” on the card to get one.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          {NUMBER_FIELDS.map((n) => (
            <Field key={n.key} label={n.label} {...(n.hint ? { hint: n.hint } : {})}>
              <input className={inputClass} inputMode="numeric" value={f[n.key]} onChange={(e) => set(n.key)(e.target.value)} />
            </Field>
          ))}
          <Field label="Confidence">
            <select className={inputClass} value={f.confidence} onChange={(e) => set('confidence')(e.target.value as ConfidenceBasis)}>
              {(Object.keys(CONFIDENCE) as ConfidenceBasis[]).map((c) => <option key={c} value={c}>{c} ({CONFIDENCE[c]})</option>)}
            </select>
          </Field>
          <Field label="Risk">
            <select className={inputClass} value={f.risk} onChange={(e) => set('risk')(e.target.value as RiskLevel)}>
              {(Object.keys(RISK_FACTOR) as RiskLevel[]).map((r) => <option key={r} value={r}>{r} ({RISK_FACTOR[r]})</option>)}
            </select>
          </Field>
        </div>
        {preview && (
          <p className="text-[13px] font-semibold text-ink" data-testid="score-preview">
            {rupeesShort(preview.expectedPerYear)} a year expected · first-year cost {rupeesShort(preview.firstYearCost)} · net {rupeesShort(preview.netFirstYear)}
          </p>
        )}
        {problem && <p className="text-[13px] font-semibold text-bad-ink" role="alert">{problem}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={saving}>{saving ? 'Saving…' : 'Save the score'}</Button>
        </div>
      </form>
    </Modal>
  );
}
