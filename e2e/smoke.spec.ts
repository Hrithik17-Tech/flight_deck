import { expect, test, type Page } from '@playwright/test';

interface Seen {
  authHeaders: (string | undefined)[];
  models: string[];
  prompts: string[];
  memoryAsks: { agent: string; ideas: { title: string }[] }[];
}

/**
 * Stand-in Open WebUI agents behind FlightDeck's /owui relay (each replies with its own id) and a stand-in
 * project memory behind /memory/ask. Records what the browser sent.
 */
async function mockAgents(page: Page): Promise<Seen> {
  const seen: Seen = { authHeaders: [], models: [], prompts: [], memoryAsks: [] };
  await page.route('**/memory/ask', (r) => {
    seen.authHeaders.push(r.request().headers()['authorization']);
    seen.memoryAsks.push(r.request().postDataJSON() as Seen['memoryAsks'][number]);
    return r.fulfill({ json: { text: 'Mock memory: the jobs area and jobs table exist.', verdict: 'partial', commit: 'wt-mock', current: true } });
  });
  await page.route('**/owui/api/models', (r) =>
    r.fulfill({ json: { data: ['gpt-4.1', 'flightdeck-market-scout', 'flightdeck-fit-size', 'flightdeck-proposal', 'flightdeck-win-loss'].map((id) => ({ id })) } }),
  );
  await page.route('**/owui/api/chat/completions', (r) => {
    const body = r.request().postDataJSON() as { model: string; messages: { content: string }[] };
    seen.authHeaders.push(r.request().headers()['authorization']);
    seen.models.push(body.model);
    seen.prompts.push(body.messages[0].content);
    return r.fulfill({ json: { choices: [{ message: { role: 'assistant', content: `Mock reply from ${body.model}.` } }] } });
  });
  return seen;
}

/** Open FlightDeck fresh, as a persona, at a route. Open WebUI is cut off unless a test mocks it first. */
async function open(page: Page, route: string, persona = 'rohan', extra = '', agents: 'off' | 'mocked' = 'off'): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('net::ERR_FAILED')) errors.push(m.text());
  });
  if (agents === 'off') await page.route('**/owui/**', (r) => r.abort());
  await page.goto(`/?reset=1&motion=reduced&as=${persona}${extra}#${route}`);
  await expect(page.locator('main h1').first()).toBeVisible();
  return errors;
}

const ROUTES: [string, string][] = [
  ['/welcome', 'rohan'],
  ['/', 'rohan'],
  ['/requests', 'rohan'],
  ['/requests/new', 'asha'],
  ['/requests/r-1042', 'ishita'],
  ['/approvals', 'farah'],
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
];

test('every screen renders with a heading and no errors', async ({ page }) => {
  for (const [route, persona] of ROUTES) {
    const errors = await open(page, route, persona);
    expect(errors, `${route} as ${persona}`).toEqual([]);
  }
});

test('the Opportunity Radar opens from its link for any seat and is not in the menu', async ({ page }) => {
  for (const persona of ['asha', 'rajiv']) {
    const errors = await open(page, '/opportunity-radar', persona);
    await expect(page.locator('main h1').first()).toHaveText('New work that grows TLE');
    expect(errors, persona).toEqual([]);
    await expect(page.locator('nav[aria-label="Main"] a[href*="opportunity-radar"]')).toHaveCount(0);
  }
  await page.reload();
  await expect(page.locator('main h1').first()).toHaveText('New work that grows TLE');
});

test('on the Opportunity Radar only board seats can pick, and others are told why', async ({ page }) => {
  await open(page, '/opportunity-radar', 'asha');
  await expect(page.getByTestId('radar-board-note')).toContainText('Only the board decides');
  await expect(page.getByRole('button', { name: 'Pick', exact: true }).first()).toBeDisabled();

  await open(page, '/opportunity-radar', 'rajiv');
  await expect(page.getByTestId('radar-board-note')).toHaveCount(0);
  await page.getByRole('button', { name: 'Pick', exact: true }).first().click();
  await expect(page.getByText('Nightly content QA: picked by the board')).toBeVisible();
});

test('the Opportunity Radar shows the market: a radar of dots, real outside signals, bets and threats', async ({ page }) => {
  const errors = await open(page, '/opportunity-radar', 'rajiv', '&depth=expert');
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
  await open(page, '/opportunity-radar', 'rohan');
  await expect(page.getByTestId('market-signal')).toHaveCount(3);
  await page.getByRole('button', { name: /^Show all \d+$/ }).click();
  expect(await page.getByTestId('market-signal').count()).toBeGreaterThan(3);
  await expect(page.getByTestId('growth-automation')).toHaveCount(8);
});

test('Radar automations in Expert: a test first, then switch on and run; other seats only look', async ({ page }) => {
  await open(page, '/opportunity-radar', 'rajiv', '&depth=expert');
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

  await open(page, '/opportunity-radar', 'asha', '&depth=expert');
  await expect(page.getByTestId('radar-automations-note')).toContainText('Only the board and the pipeline owner');
  await expect(page.getByTestId('growth-automation').first().getByRole('button', { name: 'Test', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Test all' })).toBeDisabled();
});

test('Radar AI steps go to their agent in Open WebUI; Flight Control’s steps use no AI; the key stays off the browser', async ({ page }) => {
  const seen = await mockAgents(page);
  await open(page, '/opportunity-radar', 'rajiv', '&depth=expert', 'mocked');
  await expect(page.getByTestId('radar-agents-status')).toContainText('AI steps are done by 4 agents in Open WebUI');

  const scout = page.getByTestId('growth-automation').filter({ hasText: 'Every day, 7 AM' });
  await scout.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(scout.getByTestId('agent-reply')).toContainText('Market Scout says: Mock reply from flightdeck-market-scout.');

  const filePick = page.getByTestId('growth-automation').filter({ hasText: 'When the board picks an idea' });
  await filePick.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(filePick).toContainText('Test: it would file 1 board pick');
  await expect(filePick.getByTestId('agent-reply')).toHaveCount(0);

  expect(seen.models).toEqual(['flightdeck-market-scout']);
  expect(seen.authHeaders).toEqual([undefined]);
});

test('Fit & Size checks the team’s project memory first; Market Scout does not', async ({ page }) => {
  const seen = await mockAgents(page);
  await open(page, '/opportunity-radar', 'rajiv', '&depth=expert', 'mocked');
  await expect(page.getByTestId('radar-agents-status')).toContainText('AI steps are done by 4 agents in Open WebUI');

  const scout = page.getByTestId('growth-automation').filter({ hasText: 'Every day, 7 AM' });
  await scout.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(scout.getByTestId('agent-reply')).toContainText('Market Scout says:');
  await expect(scout.getByTestId('agent-memory')).toHaveCount(0);

  const score = page.getByTestId('growth-automation').filter({ hasText: 'When a new signal card is posted' });
  await score.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(score.getByTestId('agent-reply')).toContainText('Fit & Size says: Mock reply from flightdeck-fit-size.');
  await expect(score.getByTestId('agent-memory')).toContainText('Checked the team’s project memory first. (verdict partial · graph wt-mock)');

  expect(seen.memoryAsks.map((m) => m.agent)).toEqual(['flightdeck-fit-size']);
  expect(seen.memoryAsks[0].ideas.length).toBeGreaterThan(0);
  expect(seen.prompts[0]).not.toContain('<memory>');
  expect(seen.prompts[1]).toContain('<memory>\nMock memory: the jobs area and jobs table exist.\n</memory>');
  expect(seen.authHeaders.every((h) => h === undefined)).toBe(true);
});

test('without Open WebUI the Radar says its agents are not connected, and runs keep their sample text', async ({ page }) => {
  await open(page, '/opportunity-radar', 'rohan');
  await expect(page.getByTestId('radar-agents-status')).toContainText('Agents not connected');
  const scout = page.getByTestId('growth-automation').filter({ hasText: 'Every day, 7 AM' });
  await scout.getByRole('button', { name: 'Test it' }).click();
  await expect(scout).toContainText('Test: it would check');
  await expect(scout.getByTestId('agent-reply')).toHaveCount(0);
});

test('Radar automations in Simple: one button per row walks test, switch on, pause', async ({ page }) => {
  await open(page, '/opportunity-radar', 'rohan');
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

  await open(page, '/opportunity-radar', 'asha');
  await expect(page.getByTestId('radar-automations-note')).toContainText('Only the board and the pipeline owner');
  await expect(page.getByTestId('growth-automation').first().getByRole('button', { name: 'Test it' })).toBeDisabled();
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

test('the Architecture Agent’s interview question can be answered by the tech lead', async ({ page }) => {
  await open(page, '/approvals', 'farah');
  await page.getByRole('button', { name: /Modular monolith \(recommended/ }).first().click();
  await expect(page.getByText('Answered', { exact: true }).first()).toBeVisible();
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
  await expect(nav.getByTestId('seat-screens')).toContainText('4 of 14 screens');
});

test('opening another seat’s screen offers a one-click seat switch', async ({ page }) => {
  await open(page, '/budgets', 'asha');
  await expect(page.locator('main h1').first()).toHaveText('Budgets isn’t on your seat');
  await page.getByRole('button', { name: /Neha Joshi/ }).click();
  await expect(page.locator('main h1').first()).not.toHaveText(/isn’t on your seat/);
  await expect(page.locator('nav[aria-label="Main"]').getByRole('link', { name: /^Budgets/ })).toBeVisible();
});

test('Expert view adds “Under the hood” to every screen; Simple view hides it', async ({ page }) => {
  await open(page, '/approvals', 'farah', '&depth=expert');
  const hood = page.getByRole('region', { name: 'Under the hood' });
  await expect(hood).toBeVisible();
  await expect(hood).toContainText('Step Functions');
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

test('the PII Shield removes a phone number before Intake reads the message', async ({ page }) => {
  await open(page, '/requests/new', 'asha');
  await page.locator('textarea').first().fill('1) add a holiday calendar to the LMS 2) call Rahul on 9876543210 about receipts');
  await expect(page.getByText(/PII Shield/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Send to Intake' }).click();
  await expect(page.getByText(/We found/).first()).toBeVisible({ timeout: 8000 });
  await expect(page.getByText('9876543210')).toHaveCount(0);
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

test('Simple view folds the detail away; Expert view opens it all', async ({ page }) => {
  await open(page, '/requests/r-1042', 'asha');
  await expect(page.getByRole('region', { name: 'How to use this page' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show all 15 steps' })).toBeVisible();
  await expect(page.getByText('Everything said and done, on the record')).toHaveCount(0);
  await page.getByRole('button', { name: /The full record/ }).click();
  await expect(page.getByText('Everything said and done, on the record')).toBeVisible();
  await page.getByRole('radiogroup', { name: 'How much detail' }).first().getByRole('radio', { name: 'Expert' }).click();
  await expect(page.getByRole('region', { name: 'How to use this page' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Under the hood' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show all 15 steps' })).toHaveCount(0);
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
  await expect(page.getByRole('heading', { name: /Welcome back, Rohan/ })).toBeVisible();
  await expect(page.getByText(/Everything else is moving on its own/)).toBeVisible();
  const nav = page.locator('aside nav[aria-label="Main"]');
  await expect(nav.getByRole('link', { name: /^Crew/ })).toHaveCount(0);
  await nav.getByRole('button', { name: /More screens/ }).click();
  await expect(nav.getByRole('link', { name: /^Crew/ })).toBeVisible();
  await page.getByRole('radiogroup', { name: 'How much detail' }).first().getByRole('radio', { name: 'Expert' }).click();
  await expect(page.getByText('Morning list').first()).toBeVisible();
  await expect(nav.getByText('Agents', { exact: true })).toBeVisible();
});
