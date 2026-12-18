import { Calculator } from 'lucide-react';
import { rupees, rupeesShort } from '../../domain/format';
import { CONFIDENCE, MONTHS_A_YEAR, RISK_FACTOR } from '../../domain/opportunity';
import { useExpert } from '../../store/hooks';
import { Card, CardHeader } from '../../ui/Card';
import { RADAR_RATES } from './rates';

const { rupeesPerEnrolment: ENROL, rupeesPerHour: HOUR, hoursPerPersonDay: DAY_H } = RADAR_RATES;
const TEN_A_MONTH = 10 * MONTHS_A_YEAR * ENROL;

const LINES: [string, string][] = [
  ['Value a year', `extra enrolments a month × ${MONTHS_A_YEAR} × ${rupees(ENROL)} + hours saved a month × ${MONTHS_A_YEAR} × ${rupees(HOUR)}`],
  ['Confidence', `measured ${CONFIDENCE.measured} · estimated ${CONFIDENCE.estimated} · a hunch ${CONFIDENCE.hunch}`],
  ['Risk factor', `low ${RISK_FACTOR.low} · medium ${RISK_FACTOR.medium} · high ${RISK_FACTOR.high}`],
  ['Expected a year', 'value a year × confidence × risk factor'],
  ['First-year cost', `build people-days × ${DAY_H} h × ${rupees(HOUR)} (${rupees(DAY_H * HOUR)} a day) + agent and cloud ₹ for a year`],
  ['Net first year', 'expected a year − first-year cost'],
  ['Rank', 'net first year ÷ weeks to first proof (at least 1). Ideas waiting on an outside decision are shown, never ranked onto the board.'],
  ['Threats', 'scored the same way, with enrolments at risk: the result is value protected'],
  ['No Finance line yet', 'licence, contract and fee money is shown but not counted until Finance adds a line to the rate card'],
];

/** How the score works. Simple view: one line. Expert view: the whole formula with the rate card. */
export function ScoreHow() {
  const expert = useExpert();
  if (!expert) {
    return (
      <Card className="flex items-start gap-3">
        <Calculator size={18} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
        <p className="text-[13.5px] text-ink-2">
          Each extra enrolment is worth {rupees(ENROL)} to TLE, so 10 more a month is {rupeesShort(TEN_A_MONTH)} a year. We take off what it costs to build and run, and favour ideas we can prove fastest. A threat counts the enrolments it would cost us. Money with no Finance line yet is shown, not counted.
        </p>
      </Card>
    );
  }
  return (
    <Card>
      <CardHeader icon={<Calculator size={18} />} eyebrow="Finance rate card" title="How the score works" subtitle={`Same formula in the baseline SQL pack and the jury slides. 10 extra enrolments a month = ${rupeesShort(TEN_A_MONTH)} a year.`} />
      <dl className="space-y-1.5 text-[13px]">
        {LINES.map(([k, v]) => (
          <div key={k} className="grid gap-1 sm:grid-cols-[10rem_minmax(0,1fr)]">
            <dt className="font-semibold text-ink">{k}</dt>
            <dd className="font-mono text-[12.5px] text-ink-2">{v}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
