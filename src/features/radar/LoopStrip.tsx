import { ChevronRight } from 'lucide-react';
import { Fragment } from 'react';
import { LOOP, loopCounts, type Opportunity } from '../../domain/opportunity';

interface LoopStripProps {
  ideas: readonly Opportunity[];
}

/** Spotted → Scored → Board pick → Building → Testing → Scale or kill, with a count on each step. */
export function LoopStrip({ ideas }: LoopStripProps) {
  const counts = loopCounts(ideas);
  return (
    <ol className="grid gap-2 sm:grid-cols-3 xl:flex xl:items-stretch" aria-label="The radar loop">
      {LOOP.map((step, i) => (
        <Fragment key={step.id}>
          <li className="min-w-0 flex-1 rounded-2xl border border-line bg-surface px-3.5 py-3 shadow-card">
            <div className="flex items-baseline gap-2">
              <span className="font-display text-[22px] font-extrabold leading-none text-ink tabular-nums">{counts[step.id]}</span>
              <span className="text-[13.5px] font-bold text-ink">{step.label}</span>
            </div>
            <p className="mt-1 text-[12.5px] text-muted">{step.plain}</p>
          </li>
          {i < LOOP.length - 1 && (
            <li className="hidden items-center text-faint xl:flex" aria-hidden="true">
              <ChevronRight size={16} />
            </li>
          )}
        </Fragment>
      ))}
    </ol>
  );
}
