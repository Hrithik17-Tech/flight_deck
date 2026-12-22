import { AnimatePresence } from 'framer-motion';
import { Bot, Diamond, Inbox, KeyRound, PartyPopper } from 'lucide-react';
import { useMemo } from 'react';
import { ROLES } from '../../domain/roles';
import { fmtDay } from '../../domain/time';
import { inboxFor, isOpenRequest, type InboxItem } from '../../store/selectors';
import { useNow, usePersona } from '../../store/hooks';
import { useStore } from '../../store/useStore';
import { Badge } from '../../ui/Badge';
import { EmptyState, PageHeader, Section } from '../../ui/Layout';
import { groupItems } from './approvalsHelpers';
import { CommandCard } from './cards/CommandCard';
import { LessonCard, TableCardCard, TopUpCard } from './cards/OtherCards';
import { BlockedGateCard, ConfirmCard, GateCard, PickCard, QuestionCard } from './cards/RequestCards';
import { WaitingOnOthers } from './WaitingOnOthers';
import { primaryAgentId } from '../../domain/engine/steps';
import { PoaWaitingSection } from '../poa/PoaWaiting';
import { usePoaWaitingCount } from '../poa/usePoaWaiting';

function ItemCard({ item }: { item: InboxItem }) {
  switch (item.kind) {
    case 'gate':
      return item.canAct ? <GateCard item={item} /> : <BlockedGateCard item={item} />;
    case 'pick':
      return <PickCard item={item} />;
    case 'question':
      return <QuestionCard item={item} />;
    case 'confirm':
      return <ConfirmCard item={item} />;
    case 'command':
      return <CommandCard item={item} />;
    case 'topup':
      return <TopUpCard item={item} />;
    case 'lesson':
      return <LessonCard item={item} />;
    case 'card':
      return <TableCardCard item={item} />;
    default:
      return null;
  }
}

function Explainer() {
  return (
    <div className="mb-6 grid gap-3 md:grid-cols-2">
      <div className="flex items-start gap-3 rounded-2xl border border-line bg-surface p-3.5">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[color-mix(in_srgb,var(--person)_14%,transparent)] text-person">
          <Diamond size={17} aria-hidden="true" />
        </span>
        <span className="text-[13px] text-ink-2">
          <strong className="text-ink">H0–H6 are gates in the pipeline.</strong> At each one a person decides before work moves on: pick, triage, approve the spec, choose how to build, review, accept, release.
        </span>
      </div>
      <div className="flex items-start gap-3 rounded-2xl border border-line bg-surface p-3.5">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[color-mix(in_srgb,var(--l3)_16%,transparent)] text-ink">
          <KeyRound size={17} aria-hidden="true" />
        </span>
        <span className="text-[13px] text-ink-2">
          <strong className="text-ink">L0–L4 are approvals by impact.</strong> Like a shop: the cashier rings up a sale, the manager approves a refund, only the owner closes the store. The level is set by rules, never by the agent asking.
        </span>
      </div>
    </div>
  );
}

/** Approvals from real data: every question and decision POA's requests wait on this person for. */
export function ApprovalsPage() {
  const now = useNow();
  const persona = usePersona();
  const waiting = usePoaWaitingCount();
  return (
    <>
      <PageHeader
        eyebrow={`Waiting for your yes · ${fmtDay(now)}`}
        icon={<Inbox size={14} />}
        title={waiting ? `${waiting} thing${waiting > 1 ? 's' : ''} waiting for you` : 'All clear'}
        lede={`As ${ROLES[persona.role].label.toLowerCase()}: only what your seat may answer or approve. FlightDeck checks POA every minute and tells you when something new arrives.`}
      />
      <PoaWaitingSection />
      <Explainer />
    </>
  );
}

/** The demo morning list on made-up data (kept for the story, not routed). */
export function DemoApprovalsPage() {
  const sim = useStore((s) => s.sim);
  const persona = usePersona();
  const now = useNow();
  const items = useMemo(() => inboxFor(sim, persona), [sim, persona]);
  const groups = useMemo(() => groupItems(items), [items]);
  const actionable = items.filter((i) => i.canAct).length;
  const excludeIds = useMemo(() => new Set(items.map((i) => i.requestId).filter((x): x is string => Boolean(x))), [items]);
  const agentsBusy = useMemo(() => sim.requests.filter((r) => isOpenRequest(r) && r.stepState === 'working' && primaryAgentId(r)).length, [sim.requests]);

  return (
    <>
      <PageHeader
        eyebrow={`Your morning list · ${fmtDay(now)}`}
        icon={<Inbox size={14} />}
        title={actionable ? `${actionable} thing${actionable > 1 ? 's' : ''} waiting for your yes` : 'All clear'}
        lede={`As ${ROLES[persona.role].label.toLowerCase()}: ${ROLES[persona.role].does} Sorted with the soonest due first.`}
      >
        {groups.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2">
            {groups.map((g) => (
              <a key={g.info.kind} href={`#grp-${g.info.kind}`} onClick={(e) => { e.preventDefault(); document.getElementById(`grp-${g.info.kind}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}>
                <Badge size="md" icon={<g.info.icon size={13} />}>
                  {g.items.length} · {g.info.label}
                </Badge>
              </a>
            ))}
          </div>
        )}
      </PageHeader>
      <Explainer />
      {groups.length === 0 ? (
        <div className="mb-6">
          <EmptyState icon={<PartyPopper size={22} />} title="Nothing waits for you" body={`Agents are working on ${agentsBusy} request${agentsBusy === 1 ? '' : 's'} right now. Anything that needs a person will appear here, sorted by due date.`} action={<span className="inline-flex items-center gap-1.5 text-[13px] text-muted"><Bot size={14} aria-hidden="true" /> Try another role from the top-left menu to see their list.</span>} />
        </div>
      ) : (
        groups.map((g) => (
          <Section key={g.info.kind} id={`grp-${g.info.kind}`} title={<span className="inline-flex items-center gap-2"><g.info.icon size={18} className="text-accent" aria-hidden="true" />{g.info.label} <span className="text-[14px] font-semibold text-muted">{g.items.length}</span></span>} subtitle={g.info.plain}>
            <ul className="grid gap-3 xl:grid-cols-2">
              <AnimatePresence initial={false}>
                {g.items.map((item) => (
                  <ItemCard key={item.id} item={item} />
                ))}
              </AnimatePresence>
            </ul>
          </Section>
        ))
      )}
      <WaitingOnOthers excludeIds={excludeIds} />
    </>
  );
}
