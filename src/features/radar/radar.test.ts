import { describe, expect, it } from 'vitest';
import { OPPORTUNITIES, RADAR_SAMPLE_NOTE, SIGNALS } from '../../data/opportunities';
import { missionsFor } from '../../domain/missions';
import { boardTop } from '../../domain/opportunity';
import { DEFAULT_PERMISSIONS, ROLE_ORDER } from '../../domain/roles';
import { canOpenPath, OPPORTUNITY_RADAR_PATH, screenForPath, SCREENS, UNLISTED_PATHS } from '../../domain/screens';
import { ALL_NAV, NAV } from '../../layout/nav';
import { techForPath } from '../expert/screenTech';
import { RATE_CARD } from '../scoreboard/scoreData';
import { guideForPath } from '../simple/screenGuide';
import { RADAR_RATES } from './rates';

const perms = DEFAULT_PERMISSIONS;
const isRadar = (path: string) => path.toLowerCase() === OPPORTUNITY_RADAR_PATH || path.toLowerCase().startsWith(`${OPPORTUNITY_RADAR_PATH}/`);

describe('Opportunity Radar is unlisted: hidden, not secured', () => {
  it('lives at one path', () => {
    expect(OPPORTUNITY_RADAR_PATH).toBe('/opportunity-radar');
    expect(UNLISTED_PATHS).toContain(OPPORTUNITY_RADAR_PATH);
  });

  it('is not in the screen list, so no seat sees it listed', () => {
    expect(screenForPath(OPPORTUNITY_RADAR_PATH)).toBeUndefined();
    expect(SCREENS.some((s) => isRadar(s.path))).toBe(false);
  });

  it('is not in the menu for any seat', () => {
    expect(ALL_NAV.some((i) => isRadar(i.to))).toBe(false);
    for (const role of ROLE_ORDER) {
      const visible = NAV.flatMap((g) => g.items).filter((i) => canOpenPath(perms, role, i.to));
      expect(visible.some((i) => isRadar(i.to)), role).toBe(false);
    }
  });

  it('opens for anyone who has the link', () => {
    for (const role of ROLE_ORDER) expect(canOpenPath(perms, role, OPPORTUNITY_RADAR_PATH), role).toBe(true);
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
  it('has the ten starter ideas from the spec, each with a unique id', () => {
    expect(OPPORTUNITIES).toHaveLength(10);
    expect(new Set(OPPORTUNITIES.map((o) => o.id)).size).toBe(10);
  });

  it('ties every idea to a known signal or a named source', () => {
    const known = new Set(SIGNALS.map((s) => s.id));
    for (const o of OPPORTUNITIES) {
      expect(o.signals.length + (o.otherSources?.length ?? 0), o.id).toBeGreaterThan(0);
      for (const s of o.signals) expect(known.has(s), `${o.id} ${s}`).toBe(true);
    }
  });

  it('lists the nine baseline SQL signals Q1–Q9', () => {
    expect(SIGNALS.map((s) => s.id)).toEqual(['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'Q8', 'Q9']);
  });

  it('marks only the PW pathway as waiting on an outside decision, and keeps it off the board', () => {
    const blocked = OPPORTUNITIES.filter((o) => o.needsOutsideDecision);
    expect(blocked.map((o) => o.id)).toEqual(['pw-plan-b']);
    expect(boardTop(OPPORTUNITIES, RADAR_RATES).map((o) => o.id)).not.toContain('pw-plan-b');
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
