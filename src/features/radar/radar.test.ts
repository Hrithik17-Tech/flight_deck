import { describe, expect, it } from 'vitest';
import { GROWTH_AUTOMATIONS, GROWTH_CREW } from '../../data/growthCrew';
import { MARKET_SIGNALS } from '../../data/marketSignals';
import { OPPORTUNITIES, RADAR_SAMPLE_NOTE, SIGNALS } from '../../data/opportunities';
import { missionsFor } from '../../domain/missions';
import { isSafeSourceUrl, WATCH_IDS } from '../../domain/market';
import { initialGrowthStates } from '../../domain/radarAutomations';
import { boardTop } from '../../domain/opportunity';
import { ROLES } from '../../domain/roles';
import { DEFAULT_PERMISSIONS, ROLE_ORDER } from '../../domain/roles';
import { canOpenPath, isSuperAdminPath, OPPORTUNITY_RADAR_PATH, screenForPath, SCREENS, SUPER_ADMIN_PATHS } from '../../domain/screens';
import { ALL_NAV, NAV, SEAT_NAV } from '../../layout/nav';
import { techForPath } from '../expert/screenTech';
import { RATE_CARD } from '../scoreboard/scoreData';
import { guideForPath } from '../simple/screenGuide';
import { RADAR_RATES } from './rates';

const perms = DEFAULT_PERMISSIONS;
const isRadar = (path: string) => path.toLowerCase() === OPPORTUNITY_RADAR_PATH || path.toLowerCase().startsWith(`${OPPORTUNITY_RADAR_PATH}/`);

describe('Opportunity Radar is for the super admin only', () => {
  it('lives at one path, which is a super admin path', () => {
    expect(OPPORTUNITY_RADAR_PATH).toBe('/opportunity-radar');
    expect(SUPER_ADMIN_PATHS).toContain(OPPORTUNITY_RADAR_PATH);
    expect(isSuperAdminPath('/Opportunity-Radar/')).toBe(true);
    expect(isSuperAdminPath('/opportunity-radar/anything')).toBe(true);
    expect(isSuperAdminPath('/opportunity')).toBe(false);
  });

  it('is not a seat screen, so no permission or seat opens it', () => {
    expect(screenForPath(OPPORTUNITY_RADAR_PATH)).toBeUndefined();
    expect(SCREENS.some((s) => isRadar(s.path))).toBe(false);
    expect(SEAT_NAV.some((i) => isRadar(i.to))).toBe(false);
  });

  it('is closed to every seat, even with every permission switched on', () => {
    const everything = Object.fromEntries(ROLE_ORDER.map((r) => [r, Object.values(DEFAULT_PERMISSIONS).flat()])) as typeof perms;
    for (const role of ROLE_ORDER) {
      expect(canOpenPath(perms, role, OPPORTUNITY_RADAR_PATH), role).toBe(false);
      expect(canOpenPath(everything, role, OPPORTUNITY_RADAR_PATH), role).toBe(false);
    }
  });

  it('opens for the super admin in any seat, who also opens every other screen', () => {
    for (const role of ROLE_ORDER) {
      expect(canOpenPath(perms, role, OPPORTUNITY_RADAR_PATH, true), role).toBe(true);
      for (const item of ALL_NAV) expect(canOpenPath(perms, role, item.to, true), `${role} ${item.to}`).toBe(true);
    }
  });

  it('is in the menu for the super admin only', () => {
    expect(ALL_NAV.filter((i) => isRadar(i.to))).toHaveLength(1);
    expect(NAV.find((g) => g.items.some((i) => isRadar(i.to)))?.label).toBe('Super admin');
    for (const role of ROLE_ORDER) {
      const visible = NAV.flatMap((g) => g.items).filter((i) => canOpenPath(perms, role, i.to));
      expect(visible.some((i) => isRadar(i.to)), role).toBe(false);
      const asSuper = NAV.flatMap((g) => g.items).filter((i) => canOpenPath(perms, role, i.to, true));
      expect(asSuper.some((i) => isRadar(i.to)), role).toBe(true);
    }
  });

  it('is never a mission, so nothing walks people to it', () => {
    for (const role of ROLE_ORDER) expect(missionsFor(role).some((m) => isRadar(m.route)), role).toBe(false);
  });

  it('still has its own page guide and Expert panel, shown only on the page itself', () => {
    expect(guideForPath(OPPORTUNITY_RADAR_PATH)?.path).toBe(OPPORTUNITY_RADAR_PATH);
    expect(techForPath(OPPORTUNITY_RADAR_PATH)?.path).toBe(OPPORTUNITY_RADAR_PATH);
  });
});

describe('Radar rates come from the Finance rate card', () => {
  it('uses ₹14,000 an enrolment and ₹450 an hour, 8 h a build day', () => {
    expect(RATE_CARD.rupeesPerEnrolment).toBe(14_000);
    expect(RADAR_RATES).toEqual({ rupeesPerEnrolment: RATE_CARD.rupeesPerEnrolment, rupeesPerHour: RATE_CARD.rupeesPerHour, hoursPerPersonDay: 8 });
  });
});

describe('Radar sample ideas', () => {
  it('has the ten starter ideas from the spec plus five new bets and five threats from the Outside-in paper, each with a unique id', () => {
    expect(OPPORTUNITIES).toHaveLength(20);
    expect(new Set(OPPORTUNITIES.map((o) => o.id)).size).toBe(20);
  });

  it('has the six bets and five threats of the Outside-in paper', () => {
    expect(OPPORTUNITIES.filter((o) => o.kind === 'bet').map((o) => o.id).sort()).toEqual(
      ['aedp-kit', 'employer-academies', 'internship-degree', 'pwdu-kit', 'tender-desk', 'uni-doc-check'],
    );
    expect(OPPORTUNITIES.filter((o) => o.kind === 'threat').map((o) => o.id).sort()).toEqual(
      ['ai-counsellors', 'cv-overlap', 'new-wi-degrees', 'rules-change', 'upgrad-scale'],
    );
  });

  it('gives every market idea at least one outside watch (M1–M9)', () => {
    const known = new Set(WATCH_IDS);
    for (const o of OPPORTUNITIES.filter((x) => x.scout === 'market')) {
      expect(o.watches?.length ?? 0, o.id).toBeGreaterThan(0);
      for (const w of o.watches ?? []) expect(known.has(w), `${o.id} ${w}`).toBe(true);
    }
  });

  it('counts only the internship-to-degree bet on today’s rate card; the other bets wait for a Finance line', () => {
    const bets = OPPORTUNITIES.filter((o) => o.kind === 'bet');
    expect(bets.filter((o) => !o.needsFinanceLine).map((o) => o.id)).toEqual(['internship-degree']);
  });

  it('ties every idea to a known signal or a named source', () => {
    const known = new Set(SIGNALS.map((s) => s.id));
    for (const o of OPPORTUNITIES) {
      expect(o.signals.length + (o.watches?.length ?? 0) + (o.otherSources?.length ?? 0), o.id).toBeGreaterThan(0);
      for (const s of o.signals) expect(known.has(s), `${o.id} ${s}`).toBe(true);
    }
  });

  it('lists the nine baseline SQL signals Q1–Q9', () => {
    expect(SIGNALS.map((s) => s.id)).toEqual(['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'Q8', 'Q9']);
  });

  it('marks only the two PW ideas as waiting on an outside decision, and keeps them off the board', () => {
    const blocked = OPPORTUNITIES.filter((o) => o.needsOutsideDecision);
    expect(blocked.map((o) => o.id).sort()).toEqual(['pw-plan-b', 'pwdu-kit']);
    const board = boardTop(OPPORTUNITIES, RADAR_RATES).map((o) => o.id);
    for (const id of ['pw-plan-b', 'pwdu-kit']) expect(board).not.toContain(id);
  });

  it('puts “Digivarsity never sleeps” on this month’s board', () => {
    expect(boardTop(OPPORTUNITIES, RADAR_RATES).map((o) => o.id)).toContain('never-sleeps');
  });

  it('shows the same three first bets as the jury add-on deck (slide 4)', () => {
    const board = boardTop(OPPORTUNITIES, RADAR_RATES).map((o) => o.id);
    expect([...board].sort()).toEqual(['content-qa', 'employer-desk', 'never-sleeps']);
  });

  it('ranks the sample board content QA, then employer desk, then never sleeps', () => {
    expect(boardTop(OPPORTUNITIES, RADAR_RATES).map((o) => o.id)).toEqual(['content-qa', 'employer-desk', 'never-sleeps']);
  });

  it('says plainly that the numbers are samples until the baseline pull', () => {
    expect(RADAR_SAMPLE_NOTE).toMatch(/sample/i);
    expect(RADAR_SAMPLE_NOTE).toMatch(/baseline/i);
  });
});

describe('Outside signals the market scout found', () => {
  const ideaIds = new Set(OPPORTUNITIES.map((o) => o.id));

  it('has unique ids, a known watch and a plain https source for each', () => {
    expect(new Set(MARKET_SIGNALS.map((s) => s.id)).size).toBe(MARKET_SIGNALS.length);
    for (const s of MARKET_SIGNALS) {
      expect(WATCH_IDS, s.id).toContain(s.watch);
      expect(isSafeSourceUrl(s.sourceUrl), s.id).toBe(true);
      expect(s.sourceName.length, s.id).toBeGreaterThan(0);
    }
  });

  it('links each signal only to ideas that exist', () => {
    for (const s of MARKET_SIGNALS) if (s.ideaId) expect(ideaIds.has(s.ideaId), `${s.id} → ${s.ideaId}`).toBe(true);
  });

  it('starts every bet and every threat from at least one outside signal', () => {
    const fed = new Set(MARKET_SIGNALS.map((s) => s.ideaId));
    for (const o of OPPORTUNITIES.filter((x) => x.kind === 'bet' || x.kind === 'threat')) expect(fed.has(o.id), o.id).toBe(true);
  });

  it('lists the newest first', () => {
    const at = MARKET_SIGNALS.map((s) => s.at);
    expect(at).toEqual([...at].sort((a, b) => b - a));
  });
});

describe('Growth crew and its automations', () => {
  const crew = new Set(GROWTH_CREW.map((m) => m.id));

  it('runs each automation through a known crew member and tells only known roles', () => {
    for (const a of GROWTH_AUTOMATIONS) {
      expect(crew.has(a.who), `${a.id} ${a.who}`).toBe(true);
      for (const r of a.tells) expect(Object.keys(ROLES), `${a.id} ${r}`).toContain(r);
    }
  });

  it('starts every automation as a dry run, like every other FlightDeck automation', () => {
    const states = initialGrowthStates(GROWTH_AUTOMATIONS);
    for (const a of GROWTH_AUTOMATIONS) expect(states[a.id].status, a.id).toBe('trial');
  });

  it('gives each a daily cap, and every scan job the outside watches it reads', () => {
    for (const a of GROWTH_AUTOMATIONS) {
      expect(a.maxPerDay, a.id).toBeGreaterThanOrEqual(1);
      if (a.job === 'scan') expect(a.watches?.length ?? 0, a.id).toBeGreaterThan(0);
    }
  });

  it('has a unique id for each Radar automation', () => {
    expect(new Set(GROWTH_AUTOMATIONS.map((a) => a.id)).size).toBe(GROWTH_AUTOMATIONS.length);
  });

  it('lets the Proposal agent only get a draft ready and ask: a person sends it', () => {
    const proposal = GROWTH_AUTOMATIONS.filter((a) => a.who === 'proposal');
    expect(proposal.length).toBeGreaterThan(0);
    for (const a of proposal) expect(a.mode, a.id).toBe('ask');
  });

  it('keeps the board people, not an agent', () => {
    expect(GROWTH_CREW.find((m) => m.id === 'board')?.kind).toBe('people');
  });
});
