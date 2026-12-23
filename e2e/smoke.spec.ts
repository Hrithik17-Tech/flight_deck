import { expect, test, type Page } from '@playwright/test';

interface Seen {
  authHeaders: (string | undefined)[];
  models: string[];
  prompts: string[];
  memoryAsks: { agent: string; ideas: { title: string }[]; task?: string }[];
}

/** File contents for setInputFiles (the e2e config has no Node types, so Buffer is reached through globalThis). */
const fileBytes = (text: string) => (globalThis as unknown as { Buffer: { from(s: string): never } }).Buffer.from(text);

/** The Opportunity Radar's walkthrough on sample data ("Understand this module"). */
const UNDERSTAND = '/opportunity-radar/understand';

/** A stand-in sign-in token: e2e never talks to a real FlightDeck API. */
const TOKEN = `fd_${'e'.repeat(43)}`;
const ROLE_OF: Record<string, string> = {
  asha: 'requester', rohan: 'product_owner', kabir: 'developer', farah: 'tech_lead', ishita: 'qa', vikram: 'manager',
  rajiv: 'head_of_tech', neha: 'finance', sam: 'admin', imran: 'security', meera: 'cloud',
};
const SUPER = { id: 99, username: 'superadmin', displayName: 'Super admin', role: 'super_admin', personaId: null, superAdmin: true };
const seatUser = (persona: string) => ({ id: 1, username: persona, displayName: persona, role: ROLE_OF[persona], personaId: persona, superAdmin: false });
const ok = (data: unknown) => ({ json: { success: true, data } });
const later = () => new Date(Date.now() + 3_600_000).toISOString();

/** 'seat': the persona's own account, held in its seat. 'super': the super admin, sitting in the persona's seat via ?as=. */
type Session = 'seat' | 'super' | 'none';

async function signIn(page: Page, user: typeof SUPER | ReturnType<typeof seatUser>): Promise<void> {
  await page.addInitScript(([key, token]) => {
    window.localStorage.setItem(key, JSON.stringify({ token, expiresAt: new Date(Date.now() + 3_600_000).toISOString() }));
  }, ['flightdeck:auth', TOKEN]);
  await page.route('**/api/auth/me', (r) => r.fulfill(ok({ user, expiresAt: later() })));
}

/**
 * Stand-in Radar API: Open WebUI agents (each replies with its own id) and project memory, behind
 * FlightDeck's API. Records what the browser sent.
 */
async function mockAgents(page: Page): Promise<Seen> {
  const seen: Seen = { authHeaders: [], models: [], prompts: [], memoryAsks: [] };
  await page.route('**/api/radar/memory/ask', (r) => {
    seen.authHeaders.push(r.request().headers()['authorization']);
    seen.memoryAsks.push(r.request().postDataJSON() as Seen['memoryAsks'][number]);
    return r.fulfill(ok({ text: 'Mock memory: the jobs area and jobs table exist.', verdict: 'partial', confidence: 'unconfirmed', commit: 'wt-mock', current: true }));
  });
  await page.route('**/api/radar/agents', (r) =>
    r.fulfill(ok({ ready: ['flightdeck-market-scout', 'flightdeck-fit-size', 'flightdeck-proposal', 'flightdeck-win-loss'], missing: [] })),
  );
  await page.route('**/api/radar/agents/ask', (r) => {
    const body = r.request().postDataJSON() as { agent: string; prompt: string };
    seen.authHeaders.push(r.request().headers()['authorization']);
    seen.models.push(body.agent);
    seen.prompts.push(body.prompt);
    return r.fulfill(ok({ text: `Mock reply from ${body.agent}.` }));
  });
  return seen;
}

/**
 * Open FlightDeck fresh, signed in, at a route. The Radar is the super admin's, so it opens as the
 * super admin sitting in the persona's seat; every other screen opens as the persona's own account.
 * The Radar's API is cut off unless a test mocks it first.
 */
async function open(page: Page, route: string, persona = 'rohan', extra = '', agents: 'off' | 'mocked' = 'off', session?: Session): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('net::ERR_FAILED')) errors.push(m.text());
  });
  const who = session ?? (route.startsWith('/opportunity-radar') ? 'super' : 'seat');
  if (who !== 'none') await signIn(page, who === 'super' ? SUPER : seatUser(persona));
  if (agents === 'off') await page.route('**/api/radar/**', (r) => r.abort());
  // The live Architecture Agent too, unless the test mocks it (Playwright tries the newest route first).
  if (agents === 'off') await page.route('**/api/architecture/**', (r) => r.abort());
  // The session is in the query too, so a new session always loads the page afresh (a hash-only change would not).
  await page.goto(`/?reset=1&motion=reduced&session=${who}&as=${persona}${extra}#${route}`);
  await expect(page.locator(who === 'none' ? 'h1' : 'main h1').first()).toBeVisible();
  return errors;
}

// Requests live on FlightDeck's server: unless a test mocks them, their calls go nowhere (a test's own routes are newer and win).
test.beforeEach(async ({ page }) => {
  await page.route('**/api/poa/**', (r) => r.abort());
});

const ROUTES: [string, string][] = [
  ['/welcome', 'rohan'],
  ['/', 'rohan'],
  ['/requests', 'rohan'],
  ['/requests/new', 'asha'],
  ['/requests/RUN-AB12CD', 'ishita'],
  ['/approvals', 'farah'],
  ['/architecture', 'farah'],
  ['/architecture/new', 'kabir'],
  ['/crew', 'sam'],
  ['/crew/agents/poa', 'sam'],
  ['/crew/subagents', 'sam'],
  ['/team', 'sam'],
  ['/hangar', 'sam'],
  ['/hangar/import', 'sam'],
  ['/rules', 'sam'],
  ['/memory', 'farah'],
  ['/budgets', 'neha'],
  ['/controls', 'vikram'],
  ['/automations', 'farah'],
  ['/audit', 'imran'],
  ['/scoreboard', 'rajiv'],
  ['/roadmap', 'rajiv'],
  ['/opportunity-radar', 'rohan'],
  ['/opportunity-radar/understand', 'rohan'],
  ['/opportunity-radar/context', 'rohan'],
];

test('every screen renders with a heading and no errors', async ({ page }) => {
  for (const [route, persona] of ROUTES) {
    const errors = await open(page, route, persona);
    expect(errors, `${route} as ${persona}`).toEqual([]);
  }
});

test('only the super admin can open the Opportunity Radar, and only the super admin sees it in the menu', async ({ page }) => {
  for (const persona of ['asha', 'rajiv', 'sam']) {
    const errors = await open(page, '/opportunity-radar', persona, '', 'off', 'seat');
    await expect(page.locator('main h1').first()).toHaveText('Only the super admin can open this');
    await expect(page.locator('nav[aria-label="Main"] a[href*="opportunity-radar"]')).toHaveCount(0);
    expect(errors, persona).toEqual([]);
  }
  const errors = await open(page, '/opportunity-radar', 'asha');
  await expect(page.locator('main h1').first()).toHaveText('New work that grows TLE');
  await expect(page.locator('nav[aria-label="Main"] a[href*="opportunity-radar"]')).toHaveCount(1);
  expect(errors).toEqual([]);
  await page.reload();
  await expect(page.locator('main h1').first()).toHaveText('New work that grows TLE');
});

test('on the Opportunity Radar only board seats can pick, and others are told why', async ({ page }) => {
  await open(page, UNDERSTAND, 'asha');
  await expect(page.getByTestId('radar-board-note')).toContainText('Only the board decides');
  await expect(page.getByRole('button', { name: 'Pick', exact: true }).first()).toBeDisabled();

  await open(page, UNDERSTAND, 'rajiv');
  await expect(page.getByTestId('radar-board-note')).toHaveCount(0);
  await page.getByRole('button', { name: 'Pick', exact: true }).first().click();
  await expect(page.getByText('Nightly content QA: picked by the board')).toBeVisible();
});

test('the Opportunity Radar shows the market: a radar of dots, real outside signals, bets and threats', async ({ page }) => {
  const errors = await open(page, UNDERSTAND, 'rajiv', '&depth=expert');
  const scope = page.getByTestId('radar-scope');
  await expect(scope).toBeVisible();
  expect(await page.getByTestId('radar-blip').count()).toBeGreaterThan(15);

  // A dot explains itself alongside, and jumps to its card.
  await page.getByRole('button', { name: /^Tender desk\./ }).click();
  await expect(page.getByTestId('radar-selected')).toContainText('Tender desk');
  await expect(page.getByTestId('radar-selected')).toContainText('needs a Finance line');
  await page.getByTestId('radar-selected').getByRole('button', { name: 'Open its card' }).click();
  await expect(page.getByRole('tab', { name: /New business/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#idea-tender-desk')).toBeInViewport();

  // Outside signals link to their public source safely.
  const firstSource = page.getByTestId('market-signal').first().locator('a[target="_blank"]');
  await expect(firstSource).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(firstSource).toHaveAttribute('href', /^https:\/\//);

  await page.getByRole('tab', { name: /Threats/ }).click();
  await expect(page.locator('#idea-ai-counsellors')).toContainText('a year protected');

  // The growth crew: agents and the people who decide, and automations that are tested before they go on.
  expect(await page.getByTestId('growth-node').count()).toBe(7);
  expect(await page.getByTestId('growth-automation').count()).toBeGreaterThan(5);
  expect(errors).toEqual([]);
});

test('in Simple view the Opportunity Radar stays calm: three outside signals first, each automation on one row', async ({ page }) => {
  await open(page, UNDERSTAND, 'rohan');
  await expect(page.getByTestId('market-signal')).toHaveCount(3);
  await page.getByRole('button', { name: /^Show all \d+$/ }).click();
  expect(await page.getByTestId('market-signal').count()).toBeGreaterThan(3);
  await expect(page.getByTestId('growth-automation')).toHaveCount(8);
});

test('Radar automations in Expert: a test first, then switch on and run; other seats only look', async ({ page }) => {
  await open(page, UNDERSTAND, 'rajiv', '&depth=expert');
  const row = page.getByTestId('growth-automation').filter({ hasText: 'When the board picks an idea' });
  await expect(row).toHaveAttribute('data-status', 'trial');
  await expect(row.getByRole('button', { name: 'Switch on' })).toBeDisabled();

  await row.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(row).toContainText('Test: it would file 1 board pick as a FlightDeck request: Work Discovery heat map');
  await row.getByRole('button', { name: 'Switch on' }).click();
  await expect(row).toHaveAttribute('data-status', 'on');
  await row.getByRole('button', { name: 'Run now' }).click();
  await expect(row).toContainText('Done: file 1 board pick');
  await expect(page.getByTestId('radar-automations-summary')).toContainText('1 of 8');

  await row.getByRole('button', { name: 'Pause' }).click();
  await expect(row).toHaveAttribute('data-status', 'paused');

  await row.getByRole('button', { name: 'Switch on again' }).click();
  await row.getByRole('button', { name: 'Run now' }).click();
  await expect(row.getByRole('listitem').first()).toContainText('Nothing to do: the board has not picked anything new');

  await open(page, UNDERSTAND, 'asha', '&depth=expert');
  await expect(page.getByTestId('radar-automations-note')).toContainText('Only the board and the pipeline owner');
  await expect(page.getByTestId('growth-automation').first().getByRole('button', { name: 'Test', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Test all' })).toBeDisabled();
});

test('Radar AI steps go to their agent in Open WebUI; Flight Control’s steps use no AI; the key stays off the browser', async ({ page }) => {
  const seen = await mockAgents(page);
  await open(page, UNDERSTAND, 'rajiv', '&depth=expert', 'mocked');
  await expect(page.getByTestId('radar-agents-status')).toContainText('AI steps are done by 4 agents in Open WebUI');

  const scout = page.getByTestId('growth-automation').filter({ hasText: 'Every day, 7 AM' });
  await scout.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(scout.getByTestId('agent-reply')).toContainText('Market Scout says: Mock reply from flightdeck-market-scout.');

  const filePick = page.getByTestId('growth-automation').filter({ hasText: 'When the board picks an idea' });
  await filePick.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(filePick).toContainText('Test: it would file 1 board pick');
  await expect(filePick.getByTestId('agent-reply')).toHaveCount(0);

  expect(seen.models).toEqual(['flightdeck-market-scout']);
  // The browser sends only the super admin's own sign-in token; Open WebUI's key stays on the server.
  expect(seen.authHeaders).toEqual([`Bearer ${TOKEN}`]);
});

test('Fit & Size checks the team’s project memory first; Market Scout does not', async ({ page }) => {
  const seen = await mockAgents(page);
  await open(page, UNDERSTAND, 'rajiv', '&depth=expert', 'mocked');
  await expect(page.getByTestId('radar-agents-status')).toContainText('AI steps are done by 4 agents in Open WebUI');

  const scout = page.getByTestId('growth-automation').filter({ hasText: 'Every day, 7 AM' });
  await scout.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(scout.getByTestId('agent-reply')).toContainText('Market Scout says:');
  await expect(scout.getByTestId('agent-memory')).toHaveCount(0);

  const score = page.getByTestId('growth-automation').filter({ hasText: 'When a new signal card is posted' });
  await score.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(score.getByTestId('agent-reply')).toContainText('Fit & Size says: Mock reply from flightdeck-fit-size.');
  await expect(score.getByTestId('agent-memory')).toContainText('Checked the team’s project memory first. Its answer is unconfirmed: a lead to check, not a fact. (verdict partial · unconfirmed · graph wt-mock)');

  expect(seen.memoryAsks.map((m) => m.agent)).toEqual(['flightdeck-fit-size']);
  expect(seen.memoryAsks[0].ideas.length).toBeGreaterThan(0);
  expect(seen.memoryAsks[0].task).toMatch(/^RADAR-[a-z0-9-]+$/);
  expect(seen.prompts[0]).not.toContain('<memory>');
  expect(seen.prompts[1]).toContain('<memory>\nMock memory: the jobs area and jobs table exist.\n</memory>');
  expect(seen.authHeaders.every((h) => h === `Bearer ${TOKEN}`)).toBe(true);
});

test('without Open WebUI the Radar says its agents are not connected, and runs keep their sample text', async ({ page }) => {
  await open(page, UNDERSTAND, 'rohan');
  await expect(page.getByTestId('radar-agents-status')).toContainText('Agents not connected');
  const scout = page.getByTestId('growth-automation').filter({ hasText: 'Every day, 7 AM' });
  await scout.getByRole('button', { name: 'Test it' }).click();
  await expect(scout).toContainText('Test: it would check');
  await expect(scout.getByTestId('agent-reply')).toHaveCount(0);
});

test('Radar automations in Simple: one button per row walks test, switch on, pause', async ({ page }) => {
  await open(page, UNDERSTAND, 'rohan');
  const row = page.getByTestId('growth-automation').filter({ hasText: 'When the board picks an idea' });
  await expect(row.getByRole('button')).toHaveCount(1);
  await expect(row).toContainText('Not on yet');
  await expect(row).toContainText('Acts on its own');

  await row.getByRole('button', { name: 'Test it' }).click();
  await expect(row).toContainText('Test: it would file 1 board pick');
  await expect(row).toContainText('Tested');
  await row.getByRole('button', { name: 'Switch on' }).click();
  await expect(row).toHaveAttribute('data-status', 'on');
  await expect(page.getByTestId('radar-automations-summary')).toContainText('1 of 8');
  await row.getByRole('button', { name: 'Pause' }).click();
  await expect(row).toHaveAttribute('data-status', 'paused');
  await expect(row.getByRole('button', { name: 'Switch on again' })).toBeVisible();

  await expect(page.getByRole('button', { name: 'Test all' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Run now' })).toHaveCount(0);

  await open(page, UNDERSTAND, 'asha');
  await expect(page.getByTestId('radar-automations-note')).toContainText('Only the board and the pipeline owner');
  await expect(page.getByTestId('growth-automation').first().getByRole('button', { name: 'Test it' })).toBeDisabled();
});

// ---------------------------------------------------------------- the live Radar (cards and runs on the server)

const liveIdea = (over: Record<string, unknown>) => ({
  plain: '', parked: false, signals: [], watches: [], otherSources: [], extraEnrolmentsPerMonth: 0, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'medium',
  buildPeopleDays: 0, runCostPerYear: 0, weeksToProof: 4, sample: false, version: 1, updatedAt: '2026-12-16T00:00:00.000Z', ...over,
});
const LIVE_IDEAS = [
  liveIdea({ id: 'employer-desk', title: 'Same-day employer desk', plain: 'Answer an employer the same day.', kind: 'leak', scout: 'product', stage: 'scored', signals: ['Q7'], extraEnrolmentsPerMonth: 15, confidence: 'estimated', buildPeopleDays: 15, runCostPerYear: 120000, weeksToProof: 3, sample: true }),
  liveIdea({ id: 'programs-from-chat', title: 'New programs from unmet chat demand', kind: 'gap', scout: 'product', stage: 'spotted', sample: true }),
  liveIdea({ id: 'tender-desk', title: 'Tender desk', kind: 'bet', scout: 'market', stage: 'scored', watches: ['M4'], needsFinanceLine: 'Tender revenue', extraEnrolmentsPerMonth: 2, buildPeopleDays: 8, sample: true }),
];
const LIVE_SIGNAL = {
  id: 'sidh-rfp', watch: 'M4', tone: 'opportunity', headline: 'Skill India Digital Hub RFP', means: 'A tender we could bid for.', sourceName: 'NSDC',
  sourceUrl: 'https://nsdcindia.org/x', onLabel: '8 Jun 2026', publishedAt: '2026-06-07T18:30:00.000Z', ideaId: 'tender-desk', missed: false,
};

const LIVE_AUTOMATIONS = [
  { id: 'news_signals', enabled: false, maxCardsPerRun: 5, realRunsToday: 0, testsToday: 0, maxRealRunsPerDay: 3, maxTestsPerDay: 10 },
  { id: 'outside_cards', enabled: false, maxCardsPerRun: 3, realRunsToday: 0, testsToday: 0, maxRealRunsPerDay: 3, maxTestsPerDay: 10 },
  { id: 'inside_cards', enabled: false, maxCardsPerRun: 3, realRunsToday: 0, testsToday: 0, maxRealRunsPerDay: 3, maxTestsPerDay: 10 },
];

interface LiveSeen {
  posts: { url: string; body: Record<string, unknown> }[];
}

/** Stand-in for FlightDeck's live Radar API: the board, the agents, project memory, runs, scores. */
async function mockLiveRadar(page: Page): Promise<LiveSeen> {
  const seen: LiveSeen = { posts: [] };
  const record = (r: Parameters<Parameters<Page['route']>[1]>[0]) => {
    seen.posts.push({ url: new URL(r.request().url()).pathname, body: (r.request().postDataJSON() ?? {}) as Record<string, unknown> });
  };
  await page.route('**/api/radar/board', (r) => r.fulfill(ok({ ideas: LIVE_IDEAS, signals: [LIVE_SIGNAL], runs: [] })));
  await page.route('**/api/radar/agents', (r) => r.fulfill(ok({ ready: ['flightdeck-market-scout', 'flightdeck-fit-size', 'flightdeck-proposal', 'flightdeck-win-loss', 'flightdeck-card-builder', 'flightdeck-news-scout'], missing: [] })));
  await page.route('**/api/radar/memory/status', (r) => r.fulfill(ok({ projects: [{ project: 'alumni', ok: true, current: true, commit: 'abc123' }] })));
  await page.route('**/api/radar/ideas/*/run', (r) => {
    record(r);
    const id = new URL(r.request().url()).pathname.split('/')[4];
    return r.fulfill(ok({ run: {
      id: '101', ideaId: id, job: 'size', agent: 'flightdeck-fit-size', status: 'ok', reply: 'About 10 extra enrolments a month; reuse the jobs table.', task: `RADAR-${id}`,
      memory: { used: true, text: '[alumni] Jobs table exists.', verdict: 'partial', confidence: 'unconfirmed', projects: [{ project: 'alumni' }], failed: [] },
      durationMs: 8000, by: 'superadmin', at: new Date().toISOString(), prompt: 'REAL RUN.\nJob now: suggest the score inputs',
    } }));
  });
  await page.route('**/api/radar/ideas/*/score', (r) => {
    record(r);
    const body = r.request().postDataJSON() as Record<string, unknown>;
    const card = LIVE_IDEAS[0] as Record<string, unknown>;
    return r.fulfill(ok({ idea: { ...card, ...body, sample: false, version: Number(body.version) + 1 } }));
  });
  let autos = LIVE_AUTOMATIONS.map((a) => ({ ...a }));
  const automationsView = () => ({ automations: autos, schedule: { configured: true, when: 'once a day at 7:00 AM IST' } });
  await page.route('**/api/radar/automations', (r) => r.fulfill(ok(automationsView())));
  // Any test or run not mocked more closely below: an empty, successful run that marks the automation tested.
  await page.route('**/api/radar/automations/*/*', (r) => {
    const [, , , , id, what] = new URL(r.request().url()).pathname.split('/');
    if (what === 'switch') {
      record(r);
      const on = (r.request().postDataJSON() as { on: boolean }).on;
      autos = autos.map((a) => (a.id === id ? { ...a, enabled: on } : a));
      return r.fulfill(ok(automationsView()));
    }
    record(r);
    autos = autos.map((a) => (a.id === id ? { ...a, testedAt: new Date().toISOString() } : a));
    const signals = id === 'news_signals' ? [{ id: 's9', headline: 'UGC opens apprenticeship degree round', watch: 'M6', tone: 'opportunity' }] : undefined;
    const cards = id === 'outside_cards' && what === 'run' ? [{ id: 'apprenticeship-kit-ab12', title: 'Apprenticeship degree kit', kind: 'bet' }] : [];
    return r.fulfill(ok({ run: { id: `3${autos.length}${id}`, ideaId: null, job: id === 'news_signals' ? 'find_signals' : id === 'outside_cards' ? 'build_outside' : 'build_inside', agent: id === 'news_signals' ? 'flightdeck-news-scout' : 'flightdeck-card-builder', status: 'ok', dry: what === 'test', automation: id, at: new Date().toISOString(), result: { cards, skipped: [], ...(signals ? { signals } : {}) } } }));
  });
  await page.route('**/api/radar/automations/news_signals/test', (r) => {
    record(r);
    return r.fulfill(ok({ run: { id: '202', ideaId: null, job: 'find_signals', agent: 'flightdeck-news-scout', status: 'ok', dry: true, automation: 'news_signals', reply: '{}', at: new Date().toISOString(), result: { cards: [], skipped: [], signals: [{ headline: 'UGC opens apprenticeship degree round', watch: 'M6', tone: 'opportunity' }] } } }));
  });
  await page.route('**/api/radar/automations/outside_cards/test', (r) => {
    record(r);
    return r.fulfill(ok({ run: { id: '201', ideaId: null, job: 'build_outside', agent: 'flightdeck-card-builder', status: 'ok', dry: true, automation: 'outside_cards', reply: '{}', at: new Date().toISOString(), result: { cards: [{ title: 'Skill mission bid kit', kind: 'bet' }], skipped: [] } } }));
  });
  await page.route('**/api/radar/ideas/*/delete', (r) => {
    record(r);
    return r.fulfill(ok({ deleted: new URL(r.request().url()).pathname.split('/')[4] }));
  });
  await page.route('**/api/radar/scan', (r) => {
    record(r);
    return r.fulfill(ok({ run: { id: '102', ideaId: null, job: 'scan', agent: 'flightdeck-market-scout', status: 'ok', reply: 'The NSDC tender matters most: feed the tender desk.', at: new Date().toISOString() } }));
  });
  return seen;
}

test('the live Radar works on the server’s cards: Fit & Size checks project memory first, then a person sets the score', async ({ page }) => {
  const seen = await mockLiveRadar(page);
  const errors = await open(page, '/opportunity-radar', 'rajiv', '&depth=expert', 'mocked');
  await expect(page.locator('main h1').first()).toHaveText('New work that grows TLE');
  const panel = page.getByTestId('agents-panel');
  await expect(panel).toContainText('All 6 agents ready');
  await expect(panel).toContainText('alumni: up to date');
  await expect(page.getByTestId('radar-samples-left')).toContainText('2 cards still have sample numbers');

  const card = page.getByTestId('live-board').getByTestId('idea-card').filter({ hasText: 'Same-day employer desk' });
  await card.getByRole('button', { name: 'Size it' }).click();
  await expect(card.getByTestId('run-note')).toContainText('Fit & Size says: About 10 extra enrolments');
  await expect(card.getByTestId('run-memory')).toContainText('Checked the team’s project memory first. Unconfirmed: a lead to check, not a fact.');
  expect(seen.posts[0]).toEqual({ url: '/api/radar/ideas/employer-desk/run', body: { job: 'size' } });
  await expect(page.getByTestId('activity-list')).toContainText('memory checked');

  await card.getByRole('button', { name: 'Change the score' }).click();
  const form = page.getByTestId('score-form');
  await expect(form).toContainText('Fit & Size says');
  await form.getByLabel('Extra enrolments a month').fill('10');
  await form.getByRole('button', { name: 'Save the score' }).click();
  await expect(form).toHaveCount(0);
  expect(seen.posts[1]).toMatchObject({ url: '/api/radar/ideas/employer-desk/score', body: { extraEnrolmentsPerMonth: 10, version: 1 } });
  await expect(page.getByTestId('radar-samples-left')).toContainText('1 card still has');

  await page.getByTestId('radar-scan').click();
  await expect(page.getByTestId('radar-last-scan')).toContainText('Market Scout says: The NSDC tender matters most');
  expect(seen.posts[2]?.url).toBe('/api/radar/scan');
  expect(errors).toEqual([]);
});

test('the live Radar’s automations: a test says what the Card Builder would build; cards can be deleted after a confirm', async ({ page }) => {
  const seen = await mockLiveRadar(page);
  const errors = await open(page, '/opportunity-radar', 'rajiv', '&depth=expert', 'mocked');
  await expect(page.getByTestId('radar-jumps')).toContainText('Automations: agents build cards');
  const rows = page.getByTestId('radar-automation');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText('Find outside signals in the news');
  await expect(page.getByTestId('radar-build-from-signals')).toHaveText('Test: turn signals into cards');
  await expect(page.getByTestId('radar-schedule')).toContainText('once a day at 7:00 AM IST');
  const outside = rows.filter({ hasText: 'Build cards from outside signals' });
  await expect(outside).toHaveAttribute('data-stage', 'untested');
  await expect(outside.getByRole('button', { name: 'Run now' })).toHaveCount(0);
  await outside.getByRole('button', { name: 'Test it' }).click();
  await expect(page.getByText('Test: it would build 1 card')).toBeVisible();
  expect(seen.posts[seen.posts.length - 1]?.url).toBe('/api/radar/automations/outside_cards/test');
  await expect(page.getByTestId('activity-list')).toContainText('test');

  const card = page.getByTestId('live-board').getByTestId('idea-card').filter({ hasText: 'Same-day employer desk' });
  await card.getByRole('button', { name: /^Delete/ }).click();
  const dialog = page.getByTestId('delete-card');
  await expect(dialog).toContainText('its agent runs and its history');
  await dialog.getByRole('button', { name: 'Keep it' }).click();
  await expect(page.getByTestId('delete-card')).toHaveCount(0);
  await card.getByRole('button', { name: /^Delete/ }).click();
  await page.getByTestId('delete-card').getByRole('button', { name: 'Delete the card' }).click();
  await expect(page.getByTestId('idea-card').filter({ hasText: 'Same-day employer desk' })).toHaveCount(0);
  expect(seen.posts[seen.posts.length - 1]).toEqual({ url: '/api/radar/ideas/employer-desk/delete', body: { version: 1 } });
  expect(errors).toEqual([]);
});

test('next to the signals, one button tests the Card Builder; if the automations cannot load, the page says so and offers a retry', async ({ page }) => {
  const seen = await mockLiveRadar(page);
  await open(page, '/opportunity-radar', 'rohan', '&depth=expert', 'mocked');
  await page.getByTestId('radar-find-news').click();
  await expect(page.getByText('Test: it would save 1 signal')).toBeVisible();
  expect(seen.posts[seen.posts.length - 1]?.url).toBe('/api/radar/automations/news_signals/test');
  await page.getByTestId('radar-build-from-signals').click();
  await expect(page.getByText('Test: it would build 1 card')).toBeVisible();
  expect(seen.posts[seen.posts.length - 1]?.url).toBe('/api/radar/automations/outside_cards/test');

  let fail = true;
  await page.route('**/api/radar/automations', (r) =>
    fail ? r.fulfill({ status: 503, json: { success: false, error: { code: 'down', message: 'FlightDeck’s server took too long to answer.' } } }) : r.fulfill(ok({ automations: LIVE_AUTOMATIONS, schedule: { configured: true, when: 'once a day at 7:00 AM IST' } })),
  );
  await page.reload();
  const failed = page.getByTestId('radar-automations-failed');
  await expect(failed).toContainText('took too long');
  fail = false;
  await failed.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('radar-automation')).toHaveCount(3);
  await expect(page.getByTestId('radar-schedule')).toContainText('once a day at 7:00 AM IST');
});

test('chips on the live Radar show their whole text, never cut off with “…”', async ({ page }) => {
  await mockLiveRadar(page);
  await open(page, '/opportunity-radar', 'rohan', '&depth=expert', 'mocked');
  await expect(page.getByTestId('agent-tile')).toHaveCount(7);
  for (const text of ['Checks project memory first', 'Unconfirmed answers are leads, not facts', 'Sample numbers: set the score to confirm']) {
    const chip = page.getByText(text, { exact: true }).first();
    await expect(chip).toBeVisible();
    const cut = await chip.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(cut, text).toBe(false);
  }
  for (const width of [1280, 900, 420]) {
    await page.setViewportSize({ width, height: 900 });
    const cut = await page.getByText('Checks project memory first', { exact: true }).first().evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(cut, `at ${width}px`).toBe(false);
  }
});

test('business context: experts drop in files and notes, pin the basics, and see what an agent would be told', async ({ page }) => {
  const posts: { url: string; type: string; body: string }[] = [];
  const src = (over: Record<string, unknown>) => ({ kind: 'file', pinned: false, textChars: 1200, chunks: 1, truncated: false, masked: 0, version: 1, by: 'superadmin', createdAt: '2026-12-17T10:00:00.000Z', updatedAt: '2026-12-17T10:00:00.000Z', ...over });
  let sources: Record<string, unknown>[] = [];
  const totals = () => ({ sources: sources.length, chars: 0, byTopic: sources.reduce<Record<string, number>>((m, x) => ({ ...m, [String(x.topic)]: (m[String(x.topic)] ?? 0) + 1 }), {}) });
  await page.route('**/api/radar/context', (r) => r.fulfill(ok({ sources, totals: totals(), limits: { maxFileMb: 10, maxFiles: 8, types: ['pdf', 'docx', 'pptx', 'xlsx', 'csv', 'txt', 'md', 'json', 'html'] } })));
  await page.route('**/api/radar/context/files', (r) => {
    posts.push({ url: '/files', type: r.request().headers()['content-type'] ?? '', body: r.request().postData() ?? '' });
    sources = [...sources, src({ id: '1', title: 'Employer playbook', topic: 'offer', fileName: 'Employer playbook.docx', fileType: 'docx', sizeBytes: 4096 })];
    return r.fulfill(ok({ added: [sources[0]], failed: [{ fileName: 'photo.png', reason: 'Can’t read this kind of file.' }] }));
  });
  await page.route('**/api/radar/context/notes', (r) => {
    posts.push({ url: '/notes', type: r.request().headers()['content-type'] ?? '', body: r.request().postData() ?? '' });
    sources = [src({ id: '2', kind: 'note', title: 'What does TLE do, in two sentences?', topic: 'business', pinned: true }), ...sources];
    return r.fulfill(ok({ source: sources[0] }));
  });
  await page.route('**/api/radar/context/preview*', (r) => r.fulfill(ok({ text: '[What TLE is · What does TLE do] TLE runs work-integrated degrees.', sources: [{ id: '2', title: 'What does TLE do, in two sentences?', topic: 'business' }], chars: 70 })));
  const errors = await open(page, '/opportunity-radar/context', 'rohan', '', 'mocked');
  await expect(page.locator('main h1').first()).toHaveText('Teach the agents how TLE works');
  await expect(page.getByTestId('context-summary')).toContainText('know nothing about the business yet');
  await expect(page.getByTestId('context-topic')).toHaveCount(8);

  await page.getByTestId('context-file-input').setInputFiles([
    { name: 'Employer playbook.docx', mimeType: 'application/octet-stream', buffer: fileBytes('PK fake docx') },
    { name: 'photo.png', mimeType: 'image/png', buffer: fileBytes('png') },
  ]);
  await expect(page.getByText('can’t be read')).toBeVisible();
  await page.getByTestId('context-upload-topic').selectOption('offer');
  await page.getByRole('button', { name: 'Add 1 file' }).click();
  await expect(page.getByTestId('context-source')).toHaveCount(1);
  expect(posts[0]?.type).toContain('multipart/form-data');
  expect(posts[0]?.body).toContain('name="topic"\r\n\r\noffer');
  expect(posts[0]?.body).toContain('filename="Employer playbook.docx"');
  expect(posts[0]?.body).not.toContain('photo.png');
  await expect(page.getByTestId('context-topic').filter({ hasText: 'Programmes and products' })).toHaveAttribute('data-count', '1');

  await page.getByTestId('context-topic').filter({ hasText: 'What TLE is' }).getByRole('button', { name: 'Answer this' }).click();
  const note = page.getByTestId('context-note-form');
  await expect(note.getByLabel('Title')).toHaveValue('What does TLE do, in two sentences?');
  await note.getByLabel('What should the agents know?').fill('TLE runs work-integrated degrees with partner universities and employers.');
  await note.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('context-source')).toHaveCount(2);
  expect(JSON.parse(posts[1]?.body ?? '{}')).toMatchObject({ topic: 'business', pinned: true, title: 'What does TLE do, in two sentences?' });

  await page.getByTestId('context-preview').getByLabel('A card or idea').fill('Same-day employer desk');
  await page.getByRole('button', { name: 'See what an agent gets' }).click();
  await expect(page.getByTestId('context-preview-result')).toContainText('TLE runs work-integrated degrees');
  await page.getByTestId('context-back').click();
  await expect(page.locator('main h1').first()).toHaveText('New work that grows TLE');
  await expect(page.getByTestId('radar-context-link')).toBeVisible();
  expect(errors).toEqual([]);
});

test('Simple view is calm: one autopilot switch, then new ideas to check, best ideas to pick', async ({ page }) => {
  const seen = await mockLiveRadar(page);
  const errors = await open(page, '/opportunity-radar', 'rohan', '', 'mocked');
  const pilot = page.getByTestId('radar-autopilot');
  await expect(pilot).toHaveAttribute('data-on', 'no');
  for (const expertOnly of ['agents-panel', 'radar-automations-live', 'radar-scope', 'activity-list', 'radar-jumps']) {
    await expect(page.getByTestId(expertOnly), expertOnly).toHaveCount(0);
  }
  // One spotted idea to check, the best scored ones to pick.
  const fresh = page.getByTestId('simple-idea').filter({ hasText: 'New programs from unmet chat demand' });
  await expect(fresh).toContainText('Added by you');
  await fresh.getByRole('button', { name: 'Size it' }).click();
  await expect(fresh.getByTestId('simple-sizing')).toContainText('About 10 extra enrolments');
  await expect(fresh.getByRole('button', { name: 'Set the score' })).toBeVisible();
  await expect(page.getByTestId('simple-idea').filter({ hasText: 'Same-day employer desk' }).getByRole('button', { name: 'Pick it' })).toBeVisible();

  // Autopilot: one press tests the three automations not tested yet, then switches all on.
  await page.getByTestId('radar-autopilot-on').click();
  await expect(pilot).toHaveAttribute('data-on', 'yes');
  const urls = seen.posts.map((x) => x.url);
  expect(urls.filter((u) => u.endsWith('/test'))).toEqual(['/api/radar/automations/news_signals/test', '/api/radar/automations/outside_cards/test', '/api/radar/automations/inside_cards/test']);
  expect(urls.filter((u) => u.endsWith('/switch'))).toHaveLength(3);
  await expect(page.getByText('Autopilot is on')).toBeVisible();

  // Run now: the three in order, then one summary.
  await page.getByTestId('radar-run-all').click();
  await expect(page.getByText('Found 1 news signal and 1 new idea')).toBeVisible();
  expect(seen.posts.map((x) => x.url).filter((u) => u.endsWith('/run') && u.includes('automations'))).toEqual(['/api/radar/automations/news_signals/run', '/api/radar/automations/outside_cards/run', '/api/radar/automations/inside_cards/run']);
  expect(errors).toEqual([]);
});

test('the live Radar starts empty: no sample cards or signals, just a way to add real ones', async ({ page }) => {
  await mockLiveRadar(page);
  await page.route('**/api/radar/board', (r) => r.fulfill(ok({ ideas: [], signals: [], runs: [] })));
  await open(page, '/opportunity-radar', 'rohan', '', 'mocked');
  await expect(page.getByTestId('simple-no-ideas')).toBeVisible();
  await expect(page.getByTestId('simple-idea')).toHaveCount(0);
  const errors = await open(page, '/opportunity-radar', 'rohan', '&depth=expert', 'mocked');
  await expect(page.getByTestId('radar-no-cards')).toBeVisible();
  await expect(page.getByTestId('radar-no-signals')).toBeVisible();
  await expect(page.getByTestId('idea-card')).toHaveCount(0);
  await expect(page.getByTestId('radar-scope')).toHaveCount(0);
  await expect(page.getByTestId('radar-samples-left')).toHaveCount(0);
  await expect(page.getByTestId('radar-scan')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Add the first card' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('“Understand this module” opens the walkthrough on sample data, and leads back to the live Radar', async ({ page }) => {
  await mockLiveRadar(page);
  await open(page, '/opportunity-radar', 'rohan', '', 'mocked');
  await page.getByTestId('radar-understand').first().click();
  await expect(page.locator('main h1').first()).toHaveText('How the Opportunity Radar works');
  await expect(page.getByTestId('radar-sample-note')).toBeVisible();
  await page.getByTestId('radar-back-to-live').click();
  await expect(page.locator('main h1').first()).toHaveText('New work that grows TLE');
  await expect(page.getByTestId('radar-autopilot')).toBeVisible();
});

test('without FlightDeck’s server the live Radar says why, and still offers the walkthrough', async ({ page }) => {
  const errors = await open(page, '/opportunity-radar', 'rohan');
  await expect(page.getByTestId('radar-load-failed')).toBeVisible();
  await expect(page.getByTestId('radar-understand').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('in-app navigation never leaves a blank page', async ({ page }) => {
  await open(page, '/', 'sam');
  // The demo opens at Mon 8:50 AM; at 9 AM the night report covers the page. Hold the clock for this walk.
  await page.getByRole('button', { name: 'Pause the demo clock' }).click();
  const links = page.locator('nav[aria-label="Main"] a');
  const count = await links.count();
  for (let i = 0; i < count; i += 1) {
    const link = links.nth(i);
    const label = (await link.innerText()).split('\n')[0];
    await link.click();
    await expect(page.locator('main h1').first(), `after clicking ${label}`).toBeVisible({ timeout: 4000 });
  }
});

test('a wall stops the Hidden Test Writer from serving the Coding agent', async ({ page }) => {
  await open(page, '/crew/subagents', 'sam');
  const row = page.locator('#sub-hidden-test-writer');
  await row.locator('select').selectOption('coding');
  await row.getByRole('button', { name: 'Give' }).click();
  await expect(row.getByText(/Wall rule/).first()).toBeVisible();
});

test('a requester only sees the screens for their seat', async ({ page }) => {
  await open(page, '/', 'asha');
  const nav = page.locator('nav[aria-label="Main"]');
  await expect(nav.getByRole('link', { name: /^Requests/ })).toBeVisible();
  await expect(nav.getByRole('link', { name: /^Budgets/ })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: /^Hangar/ })).toHaveCount(0);
  await expect(nav.getByTestId('seat-screens')).toContainText('4 of 15 screens');
  await expect(nav.getByRole('link', { name: /Opportunity Radar/ })).toHaveCount(0);
});

test('another seat’s screen says who can open it, with no seat switch; the super admin opens it', async ({ page }) => {
  await open(page, '/budgets', 'asha');
  await expect(page.locator('main h1').first()).toHaveText('Budgets isn’t on your seat');
  await expect(page.getByText('Who can open it')).toBeVisible();
  await expect(page.getByRole('button', { name: /Neha Joshi/ })).toHaveCount(0);

  await open(page, '/budgets', 'asha', '', 'off', 'super');
  await expect(page.locator('main h1').first()).not.toHaveText(/isn’t on your seat/);
  await expect(page.getByTestId('super-admin-note')).toBeVisible();
});

test('signed out, FlightDeck asks you to sign in; a seat fills its username; a wrong password says so', async ({ page }) => {
  await page.route('**/api/auth/login', (r) => {
    const { username, password } = r.request().postDataJSON() as { username: string; password: string };
    if (username === 'kabir' && password === 'Right-Pass-Word-1') return r.fulfill(ok({ token: TOKEN, expiresAt: later(), user: seatUser('kabir') }));
    return r.fulfill({ status: 401, json: { success: false, error: { code: 'wrong_credentials', message: 'Wrong username or password.' } } });
  });
  await page.route('**/api/auth/logout', (r) => r.fulfill(ok(null)));
  const errors = await open(page, '/', 'rohan', '', 'off', 'none');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('main').getByRole('navigation')).toHaveCount(0);

  await page.getByRole('button', { name: /Kabir Rao/ }).click();
  await expect(page.getByLabel('Username')).toHaveValue('kabir');
  await page.getByLabel('Password', { exact: true }).fill('wrong-wrong-wrong');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Wrong username or password.');

  await page.getByLabel('Password', { exact: true }).fill('Right-Pass-Word-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Welcome back, Kabir/i })).toBeVisible();

  // A seat account stays in its own seat.
  await page.getByTestId('seat-button').click();
  await expect(page.getByText('Your seat: Developer')).toBeVisible();
  await expect(page.getByRole('option')).toHaveCount(0);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  // The browser logs the wrong password's 401 itself; nothing else may fail.
  expect(errors.filter((e) => !e.includes('status of 401'))).toEqual([]);
});

test('a signed-in person changes their own password from the seat menu', async ({ page }) => {
  const sent: { currentPassword: string; newPassword: string }[] = [];
  await page.route('**/api/auth/password', (r) => {
    const body = r.request().postDataJSON() as { currentPassword: string; newPassword: string };
    sent.push(body);
    if (body.currentPassword !== 'Right-Pass-Word-1') return r.fulfill({ status: 403, json: { success: false, error: { code: 'wrong_current_password', message: 'Your current password is not right.' } } });
    return r.fulfill(ok({ otherSessionsSignedOut: 1 }));
  });
  await open(page, '/', 'kabir');
  await page.getByTestId('seat-button').click();
  await page.getByRole('button', { name: 'Change password' }).click();
  const dialog = page.getByRole('dialog', { name: 'Change your password' });
  await expect(dialog).toBeVisible();

  await dialog.getByLabel('Current password').fill('Right-Pass-Word-1');
  await dialog.getByLabel('New password', { exact: true }).fill('Admin@1234');
  await dialog.getByLabel('New password again').fill('Admin@1234');
  await dialog.getByRole('button', { name: 'Change password' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Use at least 12 characters.');
  expect(sent).toHaveLength(0);

  await dialog.getByLabel('Current password').fill('wrong-current-pass');
  await dialog.getByLabel('New password', { exact: true }).fill('orange-kettle-river-42');
  await dialog.getByLabel('New password again').fill('orange-kettle-river-42');
  await dialog.getByRole('button', { name: 'Change password' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Your current password is not right.');
  await expect(page.getByRole('heading', { name: /Welcome back, Kabir/i })).toBeVisible();

  await dialog.getByLabel('Current password').fill('Right-Pass-Word-1');
  await dialog.getByRole('button', { name: 'Change password' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Password changed')).toBeVisible();
  expect(sent[sent.length - 1]).toEqual({ currentPassword: 'Right-Pass-Word-1', newPassword: 'orange-kettle-river-42' });
});

test('the super admin can sit in any seat from the top bar', async ({ page }) => {
  await open(page, '/', 'rohan', '', 'off', 'super');
  await page.getByTestId('seat-button').click();
  await expect(page.getByText('Which seat?')).toBeVisible();
  await page.getByRole('option', { name: /Neha Joshi/ }).click();
  await expect(page.locator('nav[aria-label="Main"]').getByRole('link', { name: /^Budgets/ })).toBeVisible();
  await expect(page.getByTestId('seat-button')).toContainText('Neha Joshi');
});

test('Expert view adds “Under the hood” to every screen; Simple view hides it', async ({ page }) => {
  await open(page, '/approvals', 'farah', '&depth=expert');
  const hood = page.getByRole('region', { name: 'Under the hood' });
  await expect(hood).toBeVisible();
  await expect(hood).toContainText('Step Functions');
  // Folding it on one screen folds it on every screen, and a reload keeps it folded.
  await hood.getByRole('button', { name: /Under the hood/ }).click();
  await expect(hood).not.toContainText('Step Functions');
  await page.locator('nav[aria-label="Main"]').getByRole('link', { name: /^Requests/ }).click();
  await expect(hood.getByRole('button', { name: /Under the hood/ })).toHaveAttribute('aria-expanded', 'false');
  await page.reload();
  await expect(hood.getByRole('button', { name: /Under the hood/ })).toHaveAttribute('aria-expanded', 'false');
  await hood.getByRole('button', { name: /Under the hood/ }).click();
  await expect(hood).toContainText('Rules enforced');
  await page.getByRole('radiogroup', { name: 'How much detail' }).first().getByRole('radio', { name: 'Simple' }).click();
  await expect(hood).toHaveCount(0);
});

test('Ctrl + scroll zooms the project graph; a plain scroll does not', async ({ page }) => {
  await open(page, '/memory', 'farah');
  const map = page.getByRole('img', { name: /Project graph/ });
  const layer = page.getByTestId('atlas-zoom');
  await map.scrollIntoViewIfNeeded();
  const box = (await map.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -200);
  await expect(layer).toHaveAttribute('data-zoom', '1.00');
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -200);
  await page.keyboard.up('Control');
  await expect.poll(async () => Number(await layer.getAttribute('data-zoom'))).toBeGreaterThan(1.2);
});

test('hiding “Ask the graph” gives the map the full width', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await open(page, '/memory', 'farah');
  const map = page.getByRole('img', { name: /Project graph/ });
  const narrow = (await map.boundingBox())!.width;
  await page.getByRole('button', { name: /^Hide Ask the graph/ }).click();
  await expect.poll(async () => (await map.boundingBox())!.width).toBeGreaterThan(narrow + 300);
  await page.getByRole('button', { name: 'Ask the graph' }).click();
  await expect.poll(async () => (await map.boundingBox())!.width).toBeLessThan(narrow + 5);
});

test('the jump link finds the Hidden Test Writer even when a filter hides it', async ({ page }) => {
  await open(page, '/crew/subagents', 'sam');
  await page.getByRole('radiogroup', { name: 'Lane' }).getByRole('radio', { name: /^Build/ }).click();
  await expect(page.locator('#sub-hidden-test-writer')).toHaveCount(0);
  await page.getByRole('button', { name: 'Jump to the Hidden Test Writer' }).click();
  await expect(page.locator('#sub-hidden-test-writer')).toBeFocused();
});

test('a POA manifest imports as a draft agent', async ({ page }) => {
  await open(page, '/hangar/import', 'sam');
  const manifest = [
    'id = "frontend-mcp"',
    'name = "Frontend agent (MCP)"',
    'description = "Implements React UI changes."',
    'supported_task_types = ["UI_DEVELOPMENT", "TESTING"]',
    'permissions = ["read_repo", "write_worktree"]',
    'execution_mode = "isolated_worktree"',
    'reliability = 0.6',
    '[adapter]',
    'type = "mcp"',
    'config = { url = "https://agents.example.com/mcp", tool = "execute_task", auth_ref = "env:FRONTEND_AGENT_TOKEN" }',
  ].join('\n');
  await page.locator('textarea').first().fill(manifest);
  await page.getByRole('button', { name: /Add Frontend agent \(MCP\) to the floor/ }).click();
  await expect(page.getByText(/joined the crew/).first()).toBeVisible();
});

test('skipping the night shows the morning report', async ({ page }) => {
  await open(page, '/', 'rohan');
  await page.getByRole('button', { name: /Skip the night/ }).first().click();
  await expect(page.getByText('Good morning. The work didn’t sleep.')).toBeVisible({ timeout: 30_000 });
});

test('a tech lead writes an automation, tests it, then switches it on', async ({ page }) => {
  await open(page, '/automations', 'farah');
  await page.getByRole('button', { name: 'New automation' }).click();
  const builder = page.getByTestId('automation-builder');
  await expect(builder.getByText('You can save this')).toBeVisible();
  await builder.getByRole('button', { name: 'Save automation' }).click();
  const row = page.locator('[data-testid^="automation-auto-"]').filter({ hasText: 'Draft a fix branch when a scan finds a HIGH' }).first();
  await expect(row.getByText('Not on yet', { exact: true }).first()).toBeVisible();
  await expect(row.getByRole('button', { name: 'Switch on' })).toBeDisabled();
  await row.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(row.getByText('Tested', { exact: true }).first()).toBeVisible();
  await row.getByRole('button', { name: 'Switch on' }).click();
  await expect(row.getByText('On', { exact: true })).toBeVisible();
});

test('a tech lead cannot say yes in advance to a production rollback', async ({ page }) => {
  await open(page, '/automations', 'farah');
  await page.getByRole('button', { name: 'New automation' }).click();
  const builder = page.getByTestId('automation-builder');
  await builder.getByRole('button', { name: /Roll back to the last good release/ }).click();
  await builder.getByRole('radiogroup', { name: 'Environment' }).getByRole('radio', { name: 'Production' }).click();
  await builder.getByRole('button', { name: /Do it, then tell/ }).click();
  await expect(builder.getByText(/manager or the Head of Technology/).first()).toBeVisible();
  await expect(builder.getByRole('button', { name: 'Save automation' })).toBeDisabled();
});

test('automations are not on a requester’s seat', async ({ page }) => {
  await open(page, '/', 'asha');
  await expect(page.locator('nav[aria-label="Main"]').getByRole('link', { name: /^Automations/ })).toHaveCount(0);
});

test('the crew map opens full screen, zooms, and closes with Esc', async ({ page }) => {
  await open(page, '/crew', 'sam');
  await page.getByRole('button', { name: 'Pause the demo clock' }).click();
  const map = page.getByTestId('crew-map');
  await expect(map).toHaveAttribute('data-zoom', '1.00');
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(async () => Number(await map.getAttribute('data-zoom'))).toBeGreaterThan(1.3);
  await page.getByRole('button', { name: 'Full screen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Crew map, full screen' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('crew-map')).toBeVisible();
  const box = (await dialog.getByTestId('crew-map').boundingBox())!;
  expect(box.height).toBeGreaterThan(600);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('crew-map')).toBeVisible();
});

test('no screen scrolls sideways on a phone or a laptop', async ({ page }) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [route, persona] of ROUTES) {
      await open(page, route, persona);
      const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(extra, `${route} as ${persona} at ${width}px`).toBeLessThanOrEqual(1);
    }
  }
});

test('the menu can be hidden and brought back', async ({ page }) => {
  await open(page, '/scoreboard', 'rajiv');
  const nav = page.locator('aside nav[aria-label="Main"]');
  await expect(nav).toBeVisible();
  await page.getByRole('button', { name: 'Hide the menu' }).click();
  await expect(nav).toBeHidden();
  const main = page.locator('main');
  await expect.poll(async () => (await main.boundingBox())!.x).toBeLessThan(120);
  await page.reload();
  await expect(page.locator('main h1').first()).toBeVisible();
  await expect(nav).toBeHidden();
  await page.getByRole('button', { name: 'Show the menu' }).click();
  await expect(nav).toBeVisible();
});

test('Simple view gives a calm Home and a short menu; Expert shows everything', async ({ page }) => {
  await open(page, '/', 'rohan');
  await expect(page.getByRole('heading', { name: /Welcome back, Rohan/i })).toBeVisible();
  const nav = page.locator('aside nav[aria-label="Main"]');
  await expect(nav.getByRole('link', { name: /^Crew/ })).toHaveCount(0);
  await nav.getByRole('button', { name: /More screens/ }).click();
  await expect(nav.getByRole('link', { name: /^Crew/ })).toBeVisible();
  await page.getByRole('radiogroup', { name: 'How much detail' }).first().getByRole('radio', { name: 'Expert' }).click();
  await expect(nav.getByText('Agents', { exact: true })).toBeVisible();
});

test('a developer answers the live Architecture Agent; the tech lead signs the design off', async ({ page }) => {
  const run = { id: 'arch-0a1b2c3d4e', title: 'Online exam-centre booking for learners', requestRef: 'TDRF-1065', docVersion: 0, decision: null, startedBy: { id: 1, name: 'Kabir Rao' }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  const round = { title: 'Round 1 · B Shape', kind: 'interview', questions: [{ id: 'B1', header: 'Style', question: 'How should it be built?', multiSelect: false, options: [
    { label: 'Modular monolith (Recommended)', description: 'Team of 6.', recommended: true }, { label: 'Microservices', description: '', recommended: false }] }] };
  const doc = { filename: 'exam-booking-architecture.md', markdown: '# Exam booking\n\n## 1. Context\nBookings for 300 centres.\n\n| ID | Status |\n|---|---|\n| SEC-01 | Met |', version: 1, compliance: { met: 62, exception: 0, total: 62 }, keyDecisions: ['Modular monolith'], openQuestions: [] };
  let state: 'asking' | 'written' | 'approved' = 'asking';
  const sent: unknown[] = [];
  const view = () => state === 'asking'
    ? { run: { ...run, status: 'awaiting_input' }, session: { status: 'awaiting_input', waitingForAnswers: true, events: [{ type: 'text', text: 'Digest: 300 centres.' }, { type: 'questions', round }], openRound: round }, can: { answer: true, revise: false, retry: false, decide: false, decideWhy: 'Only the tech lead or the Head of Technology signs off a design.' } }
    : { run: { ...run, status: 'completed', docVersion: 1, decision: state === 'approved' ? 'approved' : null },
        session: { status: 'completed', waitingForAnswers: false, events: [{ type: 'document', version: 1, filename: doc.filename }], document: doc, ...(state === 'approved' ? { approval: { decision: 'approved', decidedBy: 'Farah Siddiqui', role: 'tech lead', documentVersion: 1 } } : {}) },
        can: { answer: false, revise: true, retry: false, decide: state === 'written', ...(state === 'written' ? {} : { decideWhy: 'There is no document to decide on yet.' }) } };
  await page.route('**/api/architecture/runs/arch-0a1b2c3d4e/answers', (r) => {
    sent.push(r.request().postDataJSON());
    state = 'written';
    return r.fulfill({ status: 202, json: { success: true, data: { run: { ...run, status: 'working' } } } });
  });
  await page.route('**/api/architecture/runs/arch-0a1b2c3d4e/decision', (r) => {
    sent.push(r.request().postDataJSON());
    state = 'approved';
    return r.fulfill(ok({ decision: 'approved', revising: false }));
  });
  await page.route('**/api/architecture/runs/arch-0a1b2c3d4e', (r) => r.fulfill(ok(view())));

  await page.route('**/api/radar/**', (r) => r.abort());
  const errors = await open(page, '/architecture/arch-0a1b2c3d4e', 'kabir', '', 'mocked', 'seat');
  await expect(page.getByTestId('arch-round')).toBeVisible();
  await expect(page.getByRole('radio', { name: /Modular monolith/ })).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('arch-send-answers').click();
  await expect(page.getByTestId('arch-document')).toBeVisible();
  expect(sent[0]).toEqual({ answers: [{ id: 'B1', selected: ['Modular monolith (Recommended)'] }] });
  await expect(page.getByTestId('arch-compliance')).toContainText('All 62 mandatory standards covered');

  // The tech lead decides (Kabir started it, so he cannot).
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.route('**/api/poa/**', (r) => r.abort());
  await page.route('**/api/architecture/runs/arch-0a1b2c3d4e/decision', (r) => {
    sent.push(r.request().postDataJSON());
    state = 'approved';
    return r.fulfill(ok({ decision: 'approved', revising: false }));
  });
  await page.route('**/api/architecture/runs/arch-0a1b2c3d4e', (r) => r.fulfill(ok(view())));
  await signIn(page, seatUser('farah'));
  await page.goto('/?reset=1&motion=reduced&session=seat-farah&as=farah#/architecture/arch-0a1b2c3d4e');
  await page.getByTestId('arch-approve').click();
  await expect(page.getByTestId('arch-decided')).toContainText('Farah Siddiqui');
  expect(sent[1]).toEqual({ decision: 'approved', comment: '', docVersion: 1 });
  expect(errors).toEqual([]);
});

test('a request shows where it is, who it waits on by name, and what happened so far', async ({ page }) => {
  const at = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  const request = { requestId: 'RUN-AB12CD', title: '[FlightDeck test] Alumni events list', askedBy: 1, askedByName: 'Asha Menon', status: 'AWAITING_PLAN_APPROVAL',
    stage: '', summary: '', needsPeople: true, createdAt: at(30), seenAt: at(1) };
  const ev = (id: number, over: object) => ({ id, requestId: 'RUN-AB12CD', at: at(30 - id), actorId: null, actorName: 'FlightDeck', kind: 'moved', questionKind: '', question: '', decision: '', note: '', ...over });
  const view = {
    request, status: 'AWAITING_PLAN_APPROVAL', stage: 'Plan ready', summary: 'FlightDeck is working on it (awaiting plan approval).', error: '', liveUrl: '', costUsd: 0,
    problems: [], agents: [], scope: {}, trimmed: '', can: { cancel: true }, fetchedAt: at(0),
    questions: [{ id: 'Q-plan-v1', source: 'gate', kind: 'plan_approval', prompt: 'Approve this plan so the agents can start, or reject it with feedback.',
      options: [{ id: 'approve', label: 'approve', detail: '', suggested: false }, { id: 'reject', label: 'reject', detail: '', suggested: false }],
      multi: false, allowText: true, context: {}, who: 'A product owner or a tech lead', canAnswer: false, people: ['Rohan Mehta', 'Farah Siddiqui'] }],
    history: [ev(1, { kind: 'raised', actorId: 1, actorName: 'Asha Menon' }), ev(2, { decision: 'AWAITING_PLAN_APPROVAL' })],
  };
  await page.route('**/api/poa/requests/RUN-AB12CD*', (r) => r.fulfill(ok({ view })));
  const errors = await open(page, '/requests/RUN-AB12CD', 'asha');
  await expect(page.locator('main h1').first()).toHaveText('[FlightDeck test] Alumni events list');
  await expect(page.getByText('Plan approved').first()).toBeVisible();
  await expect(page.getByTestId('poa-next-up')).toContainText('Now');
  await expect(page.getByTestId('poa-waiting-on')).toContainText('Rohan Mehta, Farah Siddiqui');
  await expect(page.getByTestId('poa-history')).toContainText('Asha Menon sent the request to FlightDeck');
  await expect(page.locator('main')).not.toContainText(/\bPOA\b/);
  expect(errors).toEqual([]);
});
