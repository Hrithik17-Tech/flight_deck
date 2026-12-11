import { Binoculars, Database, ShieldCheck } from 'lucide-react';
import { PRIVACY_RULES, SCOUTS, SIGNALS } from '../../data/opportunities';
import { Badge } from '../../ui/Badge';
import { Card, CardHeader } from '../../ui/Card';

/** The two scouts, the nine Digivarsity signals they read, and the privacy rules they follow. */
export function ScoutsPrivacy() {
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <div className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          {SCOUTS.map((s) => (
            <Card key={s.id}>
              <CardHeader icon={<Binoculars size={18} />} eyebrow={s.id === 'inside' ? 'Inside TLE' : 'Outside: Digivarsity'} title={s.name} />
              <p className="text-[13px] text-ink-2"><span className="font-semibold text-ink">Reads:</span> {s.reads}</p>
              <p className="mt-1 text-[13px] text-ink-2"><span className="font-semibold text-ink">Finds:</span> {s.finds}</p>
            </Card>
          ))}
        </div>
        <Card>
          <CardHeader icon={<Database size={18} />} eyebrow="Baseline SQL, read-only" title="Nine Digivarsity signals" subtitle="Totals only. The real first reply time and final enrolment live in the CRM." />
          <ul className="space-y-1.5">
            {SIGNALS.map((s) => (
              <li key={s.id} className="flex items-start gap-2 text-[13px]">
                <Badge tone="memory" className="shrink-0">{s.id}</Badge>
                <span className="min-w-0 flex-1 text-ink-2">{s.label}</span>
                <Badge tone={s.kind === 'leak' ? 'warn' : 'accent'} className="shrink-0">{s.kind}</Badge>
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <Card>
        <CardHeader icon={<ShieldCheck size={18} />} eyebrow="Guardrails" title="Finds work, never watches people" />
        <ul className="space-y-1.5 text-[13px] text-ink-2">
          {PRIVACY_RULES.map((rule) => (
            <li key={rule} className="flex gap-2">
              <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-good" aria-hidden="true" />
              {rule}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
