import { actionFactors, askLevel, modesFor, scopeText } from '../domain/automations';
import { DAY, HOUR, MINUTE } from '../domain/time';
import type { Automation, AutomationAction, AutomationMode, AutomationRun, AutomationTrigger, Command, Env, Role } from '../domain/types';
import { commandById } from './commands';
import { PROJECTS } from './org';

/** What Flight Control can watch for. Labels read after "When …". */
export const TRIGGERS: AutomationTrigger[] = [
  { id: 'deployed', label: 'A deploy finishes', source: 'CI/CD (CodePipeline event)', icon: 'rocket', scoped: true },
  { id: 'smoke_failed', label: 'The smoke test or /health fails after a deploy', source: 'CI/CD smoke stage and the /health check', icon: 'heart-pulse', scoped: true },
  { id: 'errors_jump', label: 'Errors or latency jump right after a deploy', source: 'CloudWatch alarm', icon: 'activity', scoped: true },
  { id: 'deploy_failed', label: 'A deploy fails', source: 'CI/CD (CodePipeline event)', icon: 'circle-x', scoped: true },
  { id: 'scan_high', label: 'A scan finds a HIGH or CRITICAL issue', source: 'Gitleaks, Semgrep and Trivy reports', icon: 'shield-alert', scoped: true },
  { id: 'tests_failed', label: 'Tests fail on a branch', source: 'CI/CD test stage', icon: 'flask-conical', scoped: true },
  { id: 'alarm', label: 'A CloudWatch alarm fires', source: 'CloudWatch alarm', icon: 'siren', scoped: true },
  { id: 'gate_waiting', label: 'A decision waits more than one working day', source: 'FlightDeck’s morning list', icon: 'hourglass', scoped: false },
  { id: 'budget_80', label: 'A department passes 80% of its AI budget', source: 'Cost Meter', icon: 'fuel', scoped: false },
  { id: 'nightly', label: 'It is 1 AM, every night', source: 'EventBridge Scheduler', icon: 'moon', scoped: true, atHour: 1 },
  { id: 'morning', label: 'It is 8:30 AM, every day', source: 'EventBridge Scheduler', icon: 'sun', scoped: false, atHour: 8.5 },
];

function fromCommand(commandId: string, rest: Omit<AutomationAction, 'factors' | 'floor' | 'switchable' | 'ownerList' | 'commandId'>): AutomationAction {
  const cmd: Command | undefined = commandById(commandId);
  if (!cmd) throw new Error(`Unknown command ${commandId}`);
  return { ...rest, commandId, factors: cmd.factors, floor: cmd.floor, switchable: cmd.switchable, ownerList: cmd.ownerList };
}

const NONE = { where: 0, undo: 0, data: 0, reach: 0, cost: 0 } as const;

/**
 * What an automation may do. Each is one catalogue command, done by the agent that owns it,
 * so the level, the walls and the budget all still apply. The last three are listed to show
 * that owner-key actions can never be automated.
 */
export const ACTIONS: AutomationAction[] = [
  fromCommand('prod_rollback', { id: 'rollback', label: 'Roll back to the last good release', done: 'rolled back to the last good release', agentId: 'devops', subagentId: 'rollback-keeper', envScoped: true, undo: 'Redeploy that release' }),
  fromCommand('redeploy_dev', { id: 'redeploy', label: 'Retry the deploy once', done: 'retried the deploy once', agentId: 'devops', envScoped: true, undo: 'Cancel the retry' }),
  fromCommand('restart_dev_service', { id: 'restart', label: 'Restart the service', done: 'restarted the service', agentId: 'devops', envScoped: true, undo: 'Nothing to undo: a restart keeps the same release' }),
  fromCommand('rerun_failed_tests', { id: 'rerun_tests', label: 'Re-run the tests that failed', done: 're-ran the failed tests and filed the results', agentId: 'testing', subagentId: 'test-runner', envScoped: true, undo: 'Ignore the new results' }),
  fromCommand('run_sandbox_tests', { id: 'run_tests', label: 'Run the acceptance tests in a sandbox', done: 'ran the acceptance tests in a sandbox and kept the evidence', agentId: 'testing', subagentId: 'test-runner', envScoped: false }),
  fromCommand('file_jira_bug', { id: 'file_bug', label: 'File a JIRA bug with the logs', done: 'filed a JIRA bug with the logs attached', agentId: 'testing', envScoped: false, undo: 'Close the bug' }),
  fromCommand('create_branch', { id: 'fix_branch', label: 'Draft a fix branch', done: 'drafted a fix branch with the finding explained', agentId: 'devops', subagentId: 'scan-explainer', envScoped: false, undo: 'Close the fix branch' }),
  fromCommand('autofix_lint', { id: 'lint', label: 'Fix formatting and lint on the story branch', done: 'fixed formatting and lint on the story branch', agentId: 'coding', envScoped: false, undo: 'Revert that commit' }),
  fromCommand('promote_uat', { id: 'promote_uat', label: 'Promote to UAT through the scan gate', done: 'promoted the build to UAT', agentId: 'devops', envScoped: false }),
  fromCommand('dast_scan_uat', { id: 'dast', label: 'Run an outside-in security scan of UAT', done: 'ran an outside-in scan of UAT', agentId: 'security', envScoped: false }),
  { id: 'notify', label: 'Tell people on Google Chat', done: 'told people on Google Chat', factors: NONE, agentId: 'fc', subagentId: 'notifier', envScoped: false },
  { id: 'nudge', label: 'Nudge the person who holds it', done: 'nudged the person who holds it, with a one-tap card', factors: NONE, agentId: 'fc', subagentId: 'notifier', envScoped: false },
  { id: 'summary', label: 'Send a plain-words summary', done: 'sent a plain-words summary', factors: NONE, agentId: 'fc', subagentId: 'plain-writer', envScoped: false },
  fromCommand('delete_prod_data', { id: 'delete_data', label: 'Delete production data', done: 'deleted production data', agentId: 'db', envScoped: false }),
  fromCommand('disable_scan_gate', { id: 'skip_gate', label: 'Switch off a scan gate', done: 'switched off a scan gate', agentId: 'devops', envScoped: false }),
  fromCommand('bulk_message_students', { id: 'bulk_message', label: 'Message every student', done: 'messaged every student', agentId: 'fc', subagentId: 'notifier', envScoped: false }),
];

export function triggerById(id: string): AutomationTrigger | undefined {
  return TRIGGERS.find((t) => t.id === id);
}

export function actionById(id: string): AutomationAction | undefined {
  return ACTIONS.find((a) => a.id === id);
}

export function projectName(id: string): string {
  return PROJECTS.find((p) => p.id === id)?.name ?? id;
}

export const AUTOMATION_CATALOG = { triggers: TRIGGERS, actions: ACTIONS, projects: PROJECTS.map((p) => p.id), projectName };

/** Roles that can be told when an automation runs. */
export const TELL_ROLES: Role[] = ['developer', 'qa', 'tech_lead', 'manager', 'product_owner', 'admin', 'security', 'cloud'];

// ---------------------------------------------------------------- the demo's automations

interface SeedSpec {
  id: string;
  name?: string;
  triggerId: string;
  actionId: string;
  project: string;
  env: Env | 'any';
  mode: AutomationMode;
  tell: Role[];
  ownerId: string;
  status: Automation['status'];
  ageDays: number;
  runs: Omit<AutomationRun, 'id'>[];
  maxPerDay?: number;
}

function seed(spec: SeedSpec, t: number): Automation {
  const trigger = triggerById(spec.triggerId);
  const action = actionById(spec.actionId);
  if (!trigger || !action) throw new Error(`Bad automation seed ${spec.id}`);
  const option = modesFor(action, spec.env).find((m) => m.mode === spec.mode);
  return {
    id: spec.id,
    name: spec.name ?? action.label,
    triggerId: trigger.id,
    actionId: action.id,
    project: spec.project,
    env: spec.env,
    scope: scopeText(spec.project, spec.env, projectName),
    mode: spec.mode,
    level: option?.level ?? askLevel(action, spec.env),
    factors: actionFactors(action, spec.env),
    triggerLabel: trigger.label,
    actionLabel: action.label,
    actionDone: action.done,
    agentId: action.agentId,
    subagentId: action.subagentId,
    commandId: action.commandId,
    atHour: trigger.atHour,
    undo: spec.mode === 'do_tell' ? action.undo : undefined,
    tell: spec.tell,
    maxPerDay: spec.maxPerDay ?? 3,
    ownerId: spec.ownerId,
    createdAt: t - spec.ageDays * DAY,
    status: spec.status,
    runs: spec.runs.map((r, i) => ({ ...r, id: `${spec.id}-run-${i}` })),
  };
}

/** Five rules the team already runs, one still being tested. Owners hold the rights each one needs. */
export function seedAutomations(t: number): Automation[] {
  const specs: SeedSpec[] = [
    {
      id: 'auto-uat-rollback', name: 'Roll UAT back when the smoke test fails', triggerId: 'smoke_failed', actionId: 'rollback', project: 'fees_api', env: 'uat',
      mode: 'do_tell', tell: ['developer', 'qa'], ownerId: 'farah', status: 'on', ageDays: 12,
      runs: [
        { at: t - 2 * DAY - 3 * HOUR, dry: true, result: 'would', text: 'Test: the AWS DevOps agent would have rolled Fees API (UAT) back to fees_api:uat-2027.01.10. Nothing was changed.' },
        { at: t - 20 * HOUR, dry: false, result: 'done', text: 'Smoke test failed on fees_api uat-2027.01.14 (/health 503). The AWS DevOps agent rolled back to uat-2027.01.10 in 2 min; Kabir and Ishita were told, with an Undo.' },
      ],
    },
    {
      id: 'auto-nightly-rerun', name: 'Re-run failed tests every night', triggerId: 'nightly', actionId: 'rerun_tests', project: 'all', env: 'dev',
      mode: 'do_tell', tell: ['qa'], ownerId: 'farah', status: 'on', ageDays: 20, maxPerDay: 1,
      runs: [
        { at: t - 8 * HOUR + 10 * MINUTE, dry: false, result: 'done', text: 'Testing agent re-ran 6 failed tests in dev: 5 passed (flaky), 1 still fails on LMS-305. QA was told.' },
      ],
    },
    {
      id: 'auto-acceptance-uat', name: 'Run the acceptance tests when a build reaches UAT', triggerId: 'deployed', actionId: 'run_tests', project: 'all', env: 'uat',
      mode: 'do', tell: ['qa'], ownerId: 'ishita', status: 'on', ageDays: 9,
      runs: [{ at: t - 5 * HOUR, dry: false, result: 'done', text: 'lms_portal reached UAT; the Testing agent ran 4 hidden acceptance tests in a sandbox: 4 passed. Evidence is in the case file.' }],
    },
    {
      id: 'auto-gate-nudge', name: 'Nudge whoever holds a decision for over a day', triggerId: 'gate_waiting', actionId: 'nudge', project: 'all', env: 'any',
      mode: 'do', tell: [], ownerId: 'sam', status: 'on', ageDays: 15,
      runs: [{ at: t - 10 * MINUTE, dry: false, result: 'done', text: 'TDRF-1051 has waited 26 working hours at triage. Flight Control nudged the product owner with a one-tap card.' }],
    },
    {
      id: 'auto-prod-errors', name: 'Get a production rollback ready when errors jump', triggerId: 'errors_jump', actionId: 'rollback', project: 'lms_portal', env: 'master',
      mode: 'ask', tell: ['developer', 'manager'], ownerId: 'vikram', status: 'on', ageDays: 6,
      runs: [{ at: t - 3 * DAY, dry: true, result: 'would', text: 'Test: the AWS DevOps agent would have prepared a rollback of LMS portal (production) and asked the manager (L3). Nothing was changed.' }],
    },
    {
      id: 'auto-scan-fix', name: 'Draft a fix branch for HIGH scan findings', triggerId: 'scan_high', actionId: 'fix_branch', project: 'crm_portal', env: 'uat',
      mode: 'do', tell: ['developer'], ownerId: 'farah', status: 'trial', ageDays: 1, runs: [],
    },
  ];
  return specs.map((s) => seed(s, t));
}
