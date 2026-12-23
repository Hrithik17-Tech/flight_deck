import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, Search, Users } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadPeople, readSync, startSync, type LastSync, type Person, type PeopleView, type SyncState } from '../../integrations/peopleApi';
import { useActions } from '../../store/hooks';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { inputClass } from '../../ui/Controls';
import { EmptyState, PageHeader, Section } from '../../ui/Layout';

type Load = { status: 'loading' } | { status: 'ready'; view: PeopleView } | { status: 'failed'; reason: string };

const POLL_MS = 5_000;

const when = (iso: string): string => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

function lastLine(last: LastSync): string {
  if (last.outcome === 'error') return `Last sync failed ${when(last.at)}${last.by ? ` (${last.by})` : ''}: ${last.error ?? 'no reason given'}`;
  const parts = [
    `${last.added ?? 0} added`,
    `${last.updated ?? 0} updated`,
    `${last.unchanged ?? 0} unchanged`,
    ...(last.notActive ? [`${last.notActive} not Active, left out`] : []),
    ...(last.skipped ? [`${last.skipped} skipped (username taken by a sign-in account)`] : []),
  ];
  return `Last sync ${when(last.at)}${last.by ? ` by ${last.by}` : ''}: ${parts.join(', ')}. ZingHR sent ${last.seen ?? 0} employees; ${last.inCompanies ?? 0} are in TLE’s two companies.`;
}

function SyncStatus({ sync }: { sync: SyncState }) {
  if (!sync.configured) {
    return (
      <p className="mt-4 flex items-start gap-2 text-[13.5px] text-warn-ink" data-testid="people-not-configured">
        <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
        ZingHR is not connected on FlightDeck’s server yet: set ZINGHR_TOKEN there, then sync.
      </p>
    );
  }
  if (sync.running) {
    return (
      <p className="mt-4 flex items-center gap-2 text-[13.5px] text-ink-2" role="status" data-testid="people-syncing">
        <Loader2 size={16} className="animate-spin" aria-hidden="true" />
        Syncing from ZingHR{sync.startedBy ? `, started by ${sync.startedBy}` : ''}{sync.startedAt ? ` at ${when(sync.startedAt)}` : ''}. ZingHR takes about three minutes to send its list; you can leave this page.
      </p>
    );
  }
  if (!sync.last) return <p className="mt-4 text-[13.5px] text-ink-2">Nobody has been synced yet. Press Sync to bring in TLE’s Active people from ZingHR.</p>;
  const failed = sync.last.outcome === 'error';
  return (
    <p className={`mt-4 flex items-start gap-2 text-[13.5px] ${failed ? 'text-bad-ink' : 'text-ink-2'}`} data-testid="people-last-sync">
      {failed ? <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" /> : <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-good-ink" aria-hidden="true" />}
      {lastLine(sync.last)}
    </p>
  );
}

const statusTone = (s: string | null) => (s === 'Active' ? 'good' : s === 'Serving Notice Period' ? 'warn' : 'neutral');

function PersonRow({ p }: { p: Person }) {
  return (
    <tr className="border-t border-line align-top" data-testid="person-row" data-code={p.employeeCode}>
      <td className="py-2.5 pr-3">
        <div className="font-semibold text-ink">{p.employeeName}</div>
        <div className="text-[12px] text-muted">{p.employeeCode}{p.email ? ` · ${p.email}` : ''}</div>
      </td>
      <td className="py-2.5 pr-3">
        <div className="text-ink-2">{p.department ?? '—'}</div>
        <div className="text-[12px] text-muted">{p.subDepartment ?? ''}</div>
      </td>
      <td className="py-2.5 pr-3">
        <div className="text-ink-2">{p.designation ?? '—'}</div>
        <div className="text-[12px] text-muted">{p.grade ? `Grade ${p.grade}` : ''}</div>
      </td>
      <td className="py-2.5 pr-3">
        <div className="text-ink-2">{p.reportingManagerName ?? '—'}</div>
        <div className="text-[12px] text-muted">{[p.reportingManagerCode, p.reportingManagerEmail].filter(Boolean).join(' · ')}</div>
      </td>
      <td className="py-2.5 pr-3 text-[12.5px] text-ink-2">{p.attributeTypeUnitCode ?? '—'}</td>
      <td className="py-2.5"><Badge tone={statusTone(p.employmentStatus)}>{p.employmentStatus ?? 'Unknown'}</Badge></td>
    </tr>
  );
}

/**
 * People (super admin only): TLE's employees from ZingHR, in FlightDeck's users table. Sync adds the Active people
 * of TeamLease Edtech Limited and TeamLease EdTech Foundation, and updates everyone already here by employee code,
 * so syncing again never adds anyone twice. Synced people cannot sign in.
 */
export function PeoplePage() {
  const { toast } = useActions();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [query, setQuery] = useState('');
  const [starting, setStarting] = useState(false);
  const alive = useRef(true);

  const reload = useCallback(() => {
    void loadPeople().then((r) => {
      if (alive.current) setLoad(r.ok ? { status: 'ready', view: r.data } : { status: 'failed', reason: r.message });
    });
  }, []);

  useEffect(() => {
    alive.current = true;
    reload();
    return () => {
      alive.current = false;
    };
  }, [reload]);

  const running = load.status === 'ready' && load.view.sync.running;
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(() => {
      void readSync().then((r) => {
        if (!alive.current || !r.ok) return;
        if (r.data.running) setLoad((l) => (l.status === 'ready' ? { ...l, view: { ...l.view, sync: r.data } } : l));
        else {
          reload();
          const last = r.data.last;
          if (last) toast({ tone: last.outcome === 'ok' ? 'good' : 'warn', title: last.outcome === 'ok' ? 'People synced from ZingHR' : 'The sync failed', body: lastLine(last) });
        }
      });
    }, POLL_MS);
    return () => clearInterval(t);
  }, [running, reload, toast]);

  const sync = async () => {
    setStarting(true);
    const r = await startSync();
    if (!alive.current) return;
    setStarting(false);
    if (!r.ok) {
      toast({ tone: 'warn', title: 'The sync did not start', body: r.message });
      return;
    }
    setLoad((l) => (l.status === 'ready' ? { ...l, view: { ...l.view, sync: r.data } } : l));
  };

  const people = load.status === 'ready' ? load.view.people : [];
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return people;
    return people.filter((p) =>
      [p.employeeName, p.employeeCode, p.email, p.department, p.subDepartment, p.designation, p.grade, p.reportingManagerName, p.attributeTypeUnitCode, p.employmentStatus]
        .some((v) => v?.toLowerCase().includes(q)),
    );
  }, [people, query]);
  const active = people.filter((p) => p.employmentStatus === 'Active').length;

  const header = (
    <PageHeader
      eyebrow="Super admin · people"
      icon={<Users size={14} />}
      title="People from ZingHR"
      lede="TLE’s employees from ZingHR, kept in FlightDeck’s users table. Sync brings in the Active people of TeamLease Edtech Limited and TeamLease EdTech Foundation, and updates everyone already here: nobody is added twice. Synced people cannot sign in."
      actions={
        <Button
          variant="primary"
          icon={running || starting ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
          disabled={load.status !== 'ready' || running || starting || !load.view.sync.configured}
          onClick={() => void sync()}
          data-testid="people-sync"
        >
          {running ? 'Syncing…' : 'Sync from ZingHR'}
        </Button>
      }
    >
      {load.status === 'ready' && <SyncStatus sync={load.view.sync} />}
    </PageHeader>
  );

  if (load.status !== 'ready') {
    return (
      <div>
        {header}
        {load.status === 'loading' ? (
          <p className="flex items-center gap-2 text-[14px] text-muted" role="status"><Loader2 size={16} className="animate-spin" /> Loading people…</p>
        ) : (
          <EmptyState title="People could not load" body={<span data-testid="people-load-failed">{load.reason}</span>} action={<Button variant="primary" icon={<RefreshCw size={15} />} onClick={reload}>Try again</Button>} />
        )}
      </div>
    );
  }

  return (
    <div>
      {header}
      <Section
        title={plural(people.length, 'person', 'people')}
        subtitle={people.length ? `${active} Active. Search by name, code, email, department, designation, grade or manager.` : undefined}
      >
        {people.length === 0 ? (
          <EmptyState icon={<Users size={20} />} title="Nobody here yet" body="Press Sync from ZingHR to bring in TLE’s Active people." />
        ) : (
          <Card>
            <label className="relative block">
              <span className="sr-only">Search people</span>
              <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" aria-hidden="true" />
              <input className={`${inputClass} pl-9`} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search people" data-testid="people-search" />
            </label>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[900px] text-left text-[13.5px]">
                <thead className="text-[12px] font-semibold uppercase tracking-wide text-muted">
                  <tr>
                    <th className="pb-2 pr-3">Name</th>
                    <th className="pb-2 pr-3">Department</th>
                    <th className="pb-2 pr-3">Designation</th>
                    <th className="pb-2 pr-3">Reporting manager</th>
                    <th className="pb-2 pr-3">Company</th>
                    <th className="pb-2">Status</th>
                  </tr>
                </thead>
                <tbody>{shown.map((p) => <PersonRow key={p.id} p={p} />)}</tbody>
              </table>
              {shown.length === 0 && <p className="py-4 text-[13.5px] text-muted">Nobody matches “{query}”.</p>}
            </div>
          </Card>
        )}
      </Section>
    </div>
  );
}
