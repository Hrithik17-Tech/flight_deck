import { Check, Lock, Save, X } from 'lucide-react';
import { useState } from 'react';
import { ACTIONS, AUTOMATION_CATALOG, TELL_ROLES, TRIGGERS } from '../../data/automations';
import { PROJECTS } from '../../data/org';
import { askLevel, createRights, ENV_PLAIN, lowerFirst, modesFor, roleWord, scopeText, sentence } from '../../domain/automations';
import { checkDraft, type AutomationDraft } from '../../domain/engine/automations';
import { ROLES } from '../../domain/roles';
import type { AutomationAction, Env } from '../../domain/types';
import { LevelBadge } from '../../components/badges';
import { NeedRole } from '../../components/RoleHints';
import { useActions, useNames, usePersona } from '../../store/hooks';
import { useStore } from '../../store/useStore';
import { ActorAvatar } from '../../ui/Avatar';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { cn } from '../../ui/cn';
import { Field, inputClass, Segmented, Slider } from '../../ui/Controls';
import { Icon } from '../../ui/Icon';
import { HowItRuns } from './HowItRuns';

const START: AutomationDraft = { name: '', triggerId: 'scan_high', actionId: 'fix_branch', project: 'lms_portal', env: 'uat', mode: 'do', tell: ['developer'], maxPerDay: 3 };

function StepTitle({ n, children }: { n: number; children: string }) {
  return (
    <div className="mb-2 flex items-center gap-2">
      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-ink text-[12px] font-bold text-bg">{n}</span>
      <h3 className="text-[14.5px] font-bold text-ink">{children}</h3>
    </div>
  );
}

function ActionChoice({ action, env, selected, onPick }: { action: AutomationAction; env: Env | 'any'; selected: boolean; onPick: () => void }) {
  const agents = useStore((s) => s.sim.agents);
  const names = useNames();
  const level = askLevel(action, env);
  const never = modesFor(action, env).length === 0;
  const agent = agents.find((a) => a.id === action.agentId);
  const notYet = action.agentId !== 'fc' && (!agent || agent.status === 'planned');
  const disabled = never || notYet;
  const who = action.agentId === 'fc' ? 'Flight Control' : names[action.agentId] ?? `${action.agentId} agent`;
  return (
    <button
      type="button"
      onClick={onPick}
      disabled={disabled}
      aria-pressed={selected}
      className={cn(
        'flex w-full items-start gap-2.5 rounded-xl border p-2.5 text-left transition-colors',
        selected ? 'border-accent bg-accent-soft' : 'border-line bg-surface hover:border-line-2',
        disabled && 'cursor-not-allowed opacity-55 hover:border-line',
      )}
    >
      <ActorAvatar id={action.agentId} size="sm" />
      <span className="min-w-0 flex-1">
        <span className="block text-[13.5px] font-semibold text-ink">{action.label}</span>
        <span className="block text-[12px] text-muted">
          {never ? (
            <span className="inline-flex items-center gap-1 font-semibold text-bad-ink"><Lock size={11} aria-hidden="true" /> Owner key: never automated</span>
          ) : notYet ? (
            `${who}: joins in Phase ${agent?.phase ?? 2}`
          ) : (
            who
          )}
        </span>
      </span>
      <LevelBadge level={level} />
    </button>
  );
}

/** "When this happens, do that": one form, a live preview, and the same checks the engine runs. */
export function AutomationBuilder({ onDone }: { onDone: () => void }) {
  const persona = usePersona();
  const perms = useStore((s) => s.sim.perms);
  const agents = useStore((s) => s.sim.agents);
  const names = useNames();
  const { createAutomation } = useActions();
  const [d, setD] = useState<AutomationDraft>(START);
  const [nameEdited, setNameEdited] = useState(false);

  const trigger = TRIGGERS.find((t) => t.id === d.triggerId)!;
  const action = ACTIONS.find((a) => a.id === d.actionId)!;
  const scoped = trigger.scoped || action.envScoped;
  const env: Env | 'any' = scoped ? (d.env === 'any' ? 'uat' : d.env) : 'any';
  const options = modesFor(action, env);
  // When the picked mode no longer fits, fall back to the safer one: ask first, never a silent pre-approval.
  const mode = options.some((o) => o.mode === d.mode) ? d.mode : (options.find((o) => o.mode === 'ask') ?? options[0])?.mode ?? 'do';
  const option = options.find((o) => o.mode === mode);
  const name = nameEdited ? d.name : `${action.label} when ${lowerFirst(trigger.label)}`;
  const draft: AutomationDraft = { ...d, env, mode, name };
  const verdict = checkDraft({ agents, perms }, persona, draft, AUTOMATION_CATALOG);
  const scope = scopeText(d.project, env, AUTOMATION_CATALOG.projectName);
  const agentName = action.agentId === 'fc' ? 'Flight Control' : `the ${names[action.agentId] ?? `${action.agentId} agent`}`;
  const line = option ? sentence(trigger, action, { mode, level: option.level, scope, agentName, tellNames: d.tell.map(roleWord), undo: action.undo }) : null;
  const set = (patch: Partial<AutomationDraft>) => setD((x) => ({ ...x, ...patch }));
  const toggleTell = (r: (typeof TELL_ROLES)[number]) => set({ tell: d.tell.includes(r) ? d.tell.filter((x) => x !== r) : [...d.tell, r] });
  const save = () => {
    if (createAutomation(draft)) onDone();
  };

  return (
    <Card padded={false} className="overflow-hidden" data-testid="automation-builder">
      <div className="grid xl:grid-cols-[minmax(0,1fr)_minmax(0,25rem)]">
        <div className="space-y-6 p-5">
          <section>
            <StepTitle n={1}>When this happens</StepTitle>
            <div className="grid gap-2 sm:grid-cols-2 2xl:grid-cols-3">
              {TRIGGERS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={t.id === d.triggerId}
                  onClick={() => set({ triggerId: t.id })}
                  className={cn('flex items-start gap-2 rounded-xl border p-2.5 text-left text-[13px] transition-colors', t.id === d.triggerId ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-2')}
                >
                  <Icon name={t.icon} size={16} className="mt-0.5 shrink-0 text-ink-2" />
                  <span>
                    <span className="block font-semibold text-ink">{t.label}</span>
                    <span className="block text-[11.5px] text-muted">{t.source}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section>
            <StepTitle n={2}>Where</StepTitle>
            {scoped ? (
              <div className="flex flex-wrap items-end gap-3">
                <Field label="Project">
                  <select className={cn(inputClass, 'w-56')} value={d.project} onChange={(e) => set({ project: e.target.value })}>
                    <option value="all">Every project</option>
                    {PROJECTS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </Field>
                <div>
                  <span className="mb-1 block text-[13px] font-semibold text-ink-2">Environment</span>
                  <Segmented<Env>
                    label="Environment"
                    value={env as Env}
                    onChange={(v) => set({ env: v })}
                    options={(['dev', 'uat', 'master'] as Env[]).map((e) => ({ value: e, label: ENV_PLAIN[e] }))}
                  />
                </div>
              </div>
            ) : (
              <p className="text-[13px] text-muted">This one isn’t tied to a project or an environment.</p>
            )}
          </section>

          <section>
            <StepTitle n={3}>Do that</StepTitle>
            <p className="mb-2 text-[12.5px] text-muted">Each action is one command from the catalogue. The agent that owns it does it, so its level, walls and budget still apply.</p>
            <div className="grid gap-2 lg:grid-cols-2">
              {ACTIONS.map((a) => <ActionChoice key={a.id} action={a} env={env} selected={a.id === d.actionId} onPick={() => set({ actionId: a.id })} />)}
            </div>
          </section>

          <section>
            <StepTitle n={4}>How it runs</StepTitle>
            {options.length === 0 ? (
              <p className="text-[13px] font-semibold text-bad-ink">Owner-key actions are never automated.</p>
            ) : (
              <div className="grid gap-2 md:grid-cols-2">
                {options.map((o) => {
                  const r = createRights(perms, persona.role, o.mode, o.level, env);
                  return (
                    <button
                      key={o.mode}
                      type="button"
                      aria-pressed={o.mode === mode}
                      onClick={() => set({ mode: o.mode })}
                      className={cn('rounded-xl border p-3 text-left transition-colors', o.mode === mode ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-2')}
                    >
                      <span className="flex items-center gap-2">
                        <LevelBadge level={o.level} />
                        <span className="text-[13.5px] font-bold text-ink">{o.label}</span>
                        {!r.ok && <Lock size={13} className="ml-auto text-faint" aria-label="Not for your seat" />}
                      </span>
                      <span className="mt-1 block text-[12.5px] text-muted">{o.plain}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          <section className="grid gap-5 md:grid-cols-2">
            <div>
              <StepTitle n={5}>Who hears about it</StepTitle>
              <div className="flex flex-wrap gap-1.5">
                {TELL_ROLES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={d.tell.includes(r)}
                    onClick={() => toggleTell(r)}
                    className={cn('rounded-full border px-2.5 py-1 text-[12.5px] font-semibold', d.tell.includes(r) ? 'border-accent bg-accent-soft text-ink' : 'border-line text-ink-2 hover:border-line-2')}
                  >
                    {d.tell.includes(r) && <Check size={12} className="mr-1 inline" aria-hidden="true" />}
                    {ROLES[r].label}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <StepTitle n={6}>Limits</StepTitle>
              <Slider label="Most runs in one day" min={1} max={10} value={d.maxPerDay} onChange={(v) => set({ maxPerDay: v })} />
              <p className="mt-1 text-[12px] text-muted">Past the limit it stops and tells you, so a broken build can’t loop.</p>
            </div>
          </section>

          <Field label="Name" hint="What people will see in the list and the black box.">
            <input className={inputClass} value={name} maxLength={80} onChange={(e) => { setNameEdited(true); set({ name: e.target.value }); }} />
          </Field>
        </div>

        <aside className="border-t border-line bg-surface-2/70 p-5 xl:border-t-0 xl:border-l">
          <div className="text-[12px] font-bold uppercase tracking-widest text-faint">In one sentence</div>
          <p className="mt-1.5 text-[14.5px] leading-snug text-ink">{line ?? 'Owner-key actions can’t be automated. Pick another action.'}</p>
          {option && (
            <div className="mt-5">
              <div className="mb-2 text-[12px] font-bold uppercase tracking-widest text-faint">Who does what</div>
              <HowItRuns vertical run={{ source: trigger.source, agentId: action.agentId, subagentId: action.subagentId, actionLabel: action.label, level: option.level, mode, tell: d.tell, undo: action.undo, ownerName: 'You' }} />
            </div>
          )}
          <div className={cn('mt-5 rounded-xl border px-3 py-2.5 text-[13px]', verdict.ok ? 'border-[color-mix(in_srgb,var(--good)_45%,transparent)] bg-[color-mix(in_srgb,var(--good)_8%,var(--surface))] text-ink-2' : 'border-[color-mix(in_srgb,var(--bad)_40%,transparent)] bg-[color-mix(in_srgb,var(--bad)_6%,var(--surface))] text-ink-2')} role="status">
            <span className={cn('mb-0.5 flex items-center gap-1.5 font-bold', verdict.ok ? 'text-good-ink' : 'text-bad-ink')}>
              {verdict.ok ? <Check size={14} aria-hidden="true" /> : <X size={14} aria-hidden="true" />}
              {verdict.ok ? 'You can save this' : 'Not yet'}
            </span>
            {verdict.reason}
          </div>
          {!verdict.ok && option && !createRights(perms, persona.role, mode, option.level, env).ok && (
            <NeedRole className="mt-2" permission={createRights(perms, persona.role, mode, option.level, env).needs} why="Someone else can save this one." />
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="primary" icon={<Save size={15} />} disabled={!verdict.ok} onClick={save}>
              Save automation
            </Button>
            <Button variant="ghost" onClick={onDone}>Cancel</Button>
          </div>
          <p className="mt-2 text-[12px] text-muted">It is not on yet when saved. Test it to see what it would do; nothing changes until you switch it on.</p>
        </aside>
      </div>
    </Card>
  );
}
