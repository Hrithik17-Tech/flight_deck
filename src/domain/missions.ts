import { canOpenPath, type ScreenRules } from './screens';
import type { DomainEvent, Mission, Permission, Role } from './types';

/**
 * Missions turn the demo into a guided game: each role has 2–3 short tasks that land on
 * the points the jury asked about (walls, approval levels, budgets, agents, memory).
 */

/** Event names emitted by store actions. Keep in one place so missions and actions agree. */
export const EV = {
  captureSubmitted: 'capture.submitted',
  captureRedacted: 'capture.redacted',
  h0Picked: 'h0.picked',
  gateDecided: 'gate.decided',
  gateBlockedSelf: 'gate.blocked.self',
  questionAnswered: 'question.answered',
  buildReadback: 'cmd.build.readback',
  buildConfirmed: 'cmd.confirm',
  testRun: 'cmd.test',
  commandKey: 'command.key',
  commandApproved: 'command.approved',
  commandRejected: 'command.rejected',
  budgetSet: 'budget.set',
  topUpDecided: 'budget.topup.decided',
  topUpRequested: 'budget.topup.requested',
  agentCreated: 'agent.created',
  agentImported: 'agent.imported',
  agentPaused: 'agent.paused',
  subagentShared: 'subagent.shared',
  subagentWall: 'subagent.wall',
  roleWall: 'role.wall',
  roleChanged: 'role.changed',
  switchToggled: 'switch.toggled',
  lessonApproved: 'lesson.approved',
  cardApproved: 'card.approved',
  atlasQuery: 'atlas.query',
  simPlayed: 'sim.played',
  harmonyPlayed: 'harmony.played',
  nightSkipped: 'night.skipped',
  pipelineOff: 'pipeline.off',
  artifactViewed: 'artifact.viewed',
  auditFiltered: 'audit.filtered',
  eraChanged: 'era.changed',
  automationCreated: 'automation.created',
  automationTested: 'automation.tested',
  automationStatus: 'automation.status',
} as const;

export const MISSIONS: Mission[] = [
  { id: 'm-all-night', role: 'everyone', title: 'Skip a night', plain: 'Fast-forward from 6 PM to 9 AM and see what the agents did while people slept.', route: '/', xp: 40, badge: 'Night Owl', when: { type: EV.nightSkipped } },
  { id: 'm-all-harmony', role: 'everyone', title: 'Play the crew', plain: 'Send a request through the crew map and watch every hand-off get read back.', route: '/crew', xp: 30, badge: 'Conductor', when: { type: EV.harmonyPlayed } },
  { id: 'm-all-atlas', role: 'everyone', title: 'Ask the graph', plain: 'Ask the project graph what else writes a column, before anyone changes it.', route: '/memory', xp: 30, badge: 'Cartographer', when: { type: EV.atlasQuery } },

  { id: 'm-req-capture', role: 'requester', title: 'Ask in plain words', plain: 'Write a request the way you’d message a colleague. Add a phone number and watch it get removed.', route: '/requests/new', xp: 30, badge: 'First Flight', when: { type: EV.captureSubmitted } },
  { id: 'm-req-pick', role: 'requester', title: 'Pick what to take up (H0)', plain: 'Intake found several needs in one message. Tick the ones you want.', route: '/approvals', xp: 20, badge: 'Clear Ask', when: { type: EV.h0Picked } },
  { id: 'm-req-uat', role: 'requester', title: 'Accept it in UAT (H5)', plain: 'Check a finished change with the plain “how to check it” guide.', route: '/approvals', xp: 30, badge: 'Seal of Approval', when: { type: EV.gateDecided, data: { gate: 'H5' } } },

  { id: 'm-po-triage', role: 'product_owner', title: 'Triage a request (H1)', plain: 'Open, merge or close a request. The agent already found a likely duplicate.', route: '/approvals', xp: 25, badge: 'Triage Pro', when: { type: EV.gateDecided, data: { gate: 'H1' } } },
  { id: 'm-po-spec', role: 'product_owner', title: 'Approve BRD + mockup (H2)', plain: 'Look at the clickable mockup and the BRD, then approve the business side.', route: '/approvals', xp: 30, badge: 'Day-One Mockup', when: { type: EV.gateDecided, data: { gate: 'H2' } } },

  { id: 'm-dev-build', role: 'developer', title: 'Hand a story to the Coding agent', plain: 'Type /agent build, read its readback, then /confirm.', route: '/requests', xp: 30, badge: 'Co-Pilot', when: { type: EV.buildConfirmed } },
  { id: 'm-dev-self', role: 'developer', title: 'Try to approve your own code', plain: 'Open the pull request you built and try to approve it. See what happens.', route: '/approvals', xp: 20, badge: 'Wall Tester', when: { type: EV.gateBlockedSelf } },

  { id: 'm-tl-review', role: 'tech_lead', title: 'Review someone else’s code (H4)', plain: 'Approve a pull request you didn’t write, with the scan summary in plain words.', route: '/approvals', xp: 25, badge: 'Second Pair of Eyes', when: { type: EV.gateDecided, data: { gate: 'H4' } } },
  { id: 'm-tl-automation', role: 'tech_lead', title: 'Write an automation', plain: 'When a scan finds a HIGH issue, have an agent draft the fix branch. Save it, then test it.', route: '/automations', xp: 30, badge: 'Autopilot', when: { type: EV.automationCreated } },
  { id: 'm-tl-lesson', role: 'tech_lead', title: 'Teach every agent a lesson', plain: 'A lesson becomes a rule for all agents only after a tech lead approves it.', route: '/memory', xp: 25, badge: 'Mentor', when: { type: EV.lessonApproved } },

  { id: 'm-qa-hidden', role: 'qa', title: 'Open the hidden tests', plain: 'See the acceptance tests the builders and the Coding agent never see.', route: '/requests', xp: 20, badge: 'Keeper of Tests', when: { type: EV.artifactViewed, data: { kind: 'hidden_tests' } } },
  { id: 'm-qa-test', role: 'qa', title: 'Run tests on demand', plain: 'Type /agent test on a request in dev and get evidence back.', route: '/requests', xp: 20, badge: 'Test Pilot', when: { type: EV.testRun } },

  { id: 'm-mgr-release', role: 'manager', title: 'Say yes to a release (H6 · L3)', plain: 'A production release needs the developer and you. The rollback image is ready.', route: '/approvals', xp: 30, badge: 'Release Captain', when: { type: EV.gateDecided, data: { gate: 'H6' } } },
  { id: 'm-mgr-auto-on', role: 'manager', title: 'Switch on a tested automation', plain: 'Test an automation once, read what it would do, then switch it on.', route: '/automations', xp: 20, badge: 'Trusted Autopilot', when: { type: EV.automationStatus, data: { status: 'on' } } },
  { id: 'm-mgr-switch', role: 'manager', title: 'Switch on auto-rollback', plain: 'Turn an L3 rollback into L1 “do and tell” for one project, with an Undo.', route: '/controls', xp: 20, badge: 'Safety Net', when: { type: EV.switchToggled, data: { env: 'master' } } },

  { id: 'm-hot-l4', role: 'head_of_tech', title: 'Turn an owner key (L4)', plain: 'L4 actions need two keys. Turn yours on an infrastructure change.', route: '/approvals', xp: 30, badge: 'Key Holder', when: { type: EV.commandKey, data: { level: 4 } } },

  { id: 'm-fin-budget', role: 'finance', title: 'Set a department’s AI budget', plain: 'Give Operations a monthly AI budget and see the forecast move.', route: '/budgets', xp: 25, badge: 'Fuel Master', when: { type: EV.budgetSet } },
  { id: 'm-fin-topup', role: 'finance', title: 'Answer a top-up request', plain: 'Admissions is near its limit in admission season. Approve or refuse more fuel.', route: '/budgets', xp: 25, badge: 'Steady Hand', when: { type: EV.topUpDecided } },

  { id: 'm-admin-build', role: 'admin', title: 'Build a new agent', plain: 'Use the Hangar to design an agent: lane, brain, crew, permissions and budget.', route: '/hangar', xp: 40, badge: 'Hangar Engineer', when: { type: EV.agentCreated } },
  { id: 'm-admin-share', role: 'admin', title: 'Share a subagent, meet a wall', plain: 'Try to give the Coding agent the Hidden Test Writer.', route: '/crew/subagents', xp: 25, badge: 'Wall Keeper', when: { type: EV.subagentWall } },
  { id: 'm-admin-import', role: 'admin', title: 'Import a team’s agent card', plain: 'Paste an agent card from a team member and see it join the crew.', route: '/hangar/import', xp: 30, badge: 'Recruiter', when: { type: EV.agentImported } },

  { id: 'm-sec-evidence', role: 'security', title: 'Find the safeguard evidence', plain: 'Filter the black box to the moments a privacy control fired.', route: '/audit', xp: 25, badge: 'Shield', when: { type: EV.auditFiltered } },
  { id: 'm-cloud-key', role: 'cloud', title: 'Second key on an infra change', plain: 'IAM changes need the Head of Tech and you. Turn your key.', route: '/approvals', xp: 30, badge: 'Two-Key Rule', when: { type: EV.commandKey, data: { level: 4, role: 'cloud' } } },
];

function dataMatches(want: Mission['when']['data'], got: DomainEvent['data']): boolean {
  if (!want) return true;
  return Object.entries(want).every(([k, v]) => got?.[k] === v);
}

export function missionMatches(m: Mission, e: DomainEvent): boolean {
  if (m.when.type !== e.type) return false;
  if (m.role !== 'everyone' && e.role !== m.role) return false;
  return dataMatches(m.when.data, e.data);
}

/** Missions newly completed by an event. */
export function completedBy(missions: Mission[], done: string[], e: DomainEvent): Mission[] {
  return missions.filter((m) => !done.includes(m.id) && missionMatches(m, e));
}

/** A role's missions. With the permission matrix, missions on screens the role can't open are left out. */
export function missionsFor(role: Role, perms?: Record<Role, Permission[]>, rules: ScreenRules = {}): Mission[] {
  return MISSIONS.filter((m) => (m.role === role || m.role === 'everyone') && (!perms || canOpenPath(perms, role, m.route, false, rules)));
}

export function xpOf(done: string[]): number {
  return MISSIONS.filter((m) => done.includes(m.id)).reduce((s, m) => s + m.xp, 0);
}

export function pilotRank(xp: number): { rank: string; next: number | null } {
  const ranks: [number, string][] = [
    [0, 'Ground crew'],
    [60, 'Cadet'],
    [150, 'First officer'],
    [300, 'Captain'],
    [500, 'Flight commander'],
  ];
  let current = ranks[0][1];
  let next: number | null = null;
  for (let i = 0; i < ranks.length; i += 1) {
    if (xp >= ranks[i][0]) {
      current = ranks[i][1];
      next = ranks[i + 1]?.[0] ?? null;
    }
  }
  return { rank: current, next };
}
