import { Binoculars, Database, Globe, ShieldCheck } from 'lucide-react';
import { OUTSIDE_RULES, PRIVACY_RULES, SCOUTS, SIGNALS } from '../../data/opportunities';
import { WATCH_IDS, WATCHES } from '../../domain/market';
import type { ScoutId } from '../../domain/opportunity';
import { Badge } from '../../ui/Badge';
import { Card, CardHeader } from '../../ui/Card';

const EYEBROW: Record<ScoutId, string> = { inside: 'Inside TLE', product: 'Our apps', market: 'Outside TLE' };

function Rules({ title, rules }: { title: string; rules: readonly string[] }) {
  return (
    <div>
      <div className="mb-1.5 text-[12px] font-bold tracking-[0.08em] text-muted uppercase">{title}</div>
      <ul className="space-y-1.5 text-[13px] text-ink-2">
        {rules.map((rule) => (
          <li key={rule} className="flex gap-2">
            <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-good" aria-hidden="true" />
            {rule}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The three scouts, what they read (Digivarsity signals Q1–Q9, outside watches M1–M9), and the rules they follow. */
export function ScoutsPrivacy() {
  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-3">
        {SCOUTS.map((s) => (
          <Card key={s.id}>
            <CardHeader icon={<Binoculars size={18} />} eyebrow={EYEBROW[s.id]} title={s.name} />
            <p className="text-[13px] text-ink-2"><span className="font-semibold text-ink">Reads:</span> {s.reads}</p>
            <p className="mt-1 text-[13px] text-ink-2"><span className="font-semibold text-ink">Finds:</span> {s.finds}</p>
          </Card>
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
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
        <Card>
          <CardHeader icon={<Globe size={18} />} eyebrow="Public sources only" title="Nine outside watches" subtitle="M1–M5 keep their meaning from the Radar plan; M6–M9 are new." />
          <ul className="space-y-1.5">
            {WATCH_IDS.map((id) => (
              <li key={id} className="flex items-start gap-2 text-[13px]">
                <Badge tone="memory" className="shrink-0">{id}</Badge>
                <span className="min-w-0 flex-1 text-ink-2"><span className="font-semibold text-ink">{WATCHES[id].name}:</span> {WATCHES[id].asks}</span>
                <Badge className="shrink-0">{WATCHES[id].cadence}</Badge>
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <Card>
        <CardHeader icon={<ShieldCheck size={18} />} eyebrow="Guardrails" title="Finds work, never watches people" />
        <div className="grid gap-4 md:grid-cols-2">
          <Rules title="Inside and in our apps" rules={PRIVACY_RULES} />
          <Rules title="Outside TLE" rules={OUTSIDE_RULES} />
        </div>
      </Card>
    </div>
  );
}
