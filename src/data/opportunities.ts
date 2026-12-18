import type { Opportunity, OpportunityKind, ScoutId, SignalId } from '../domain/opportunity';
import { istTime } from '../domain/time';

/**
 * Opportunity Radar sample data. The ten starter ideas and the nine Digivarsity signals come from
 * RADAR-SPEC.md; the bets and threats come from the Outside-in paper. Every number is made up until
 * the baseline SQL is run; the outside signals behind the bets are real public news (data/marketSignals.ts).
 */

export const RADAR_SAMPLE_NOTE = 'Sample numbers until the baseline pull. Outside signals are real public news (checked 15 Dec 2026); every score is still a sample.';

export interface Signal {
  id: SignalId;
  label: string;
  kind: Extract<OpportunityKind, 'leak' | 'gap'>;
  tables: string;
}

export const SIGNALS: readonly Signal[] = [
  { id: 'Q1', label: 'Lead clock: leads by hour and weekday, and the share outside 9 AM–6 PM Mon–Sat', kind: 'leak', tables: 'leads' },
  { id: 'Q2', label: 'Funnel by source, office hours vs after hours', kind: 'leak', tables: 'leads' },
  { id: 'Q3', label: 'Apply Now black hole: sent to a university portal, never came back', kind: 'leak', tables: 'leads, programs' },
  { id: 'Q4', label: 'Questions the chatbot could not answer', kind: 'gap', tables: 'chatbot_conversations' },
  { id: 'Q5', label: 'Notify Me demand for closed admissions', kind: 'gap', tables: 'admission_announcements' },
  { id: 'Q6', label: 'Interest without a lead: viewed, saved, compared', kind: 'leak', tables: 'recently_viewed, saved_programs, compare_histories' },
  { id: 'Q7', label: 'Employer enquiries by status and days waiting', kind: 'leak', tables: 'corporate_partnership_enquiries' },
  { id: 'Q8', label: 'Employer vacancies vs what learners want to study', kind: 'gap', tables: 'corporate_job_opportunities, resume_analyses' },
  { id: 'Q9', label: 'Content QA: missing fees, mixed fee periods, duplicates, no apply link', kind: 'leak', tables: 'programs, universities' },
];

export interface ScoutInfo {
  id: ScoutId;
  name: string;
  reads: string;
  finds: string;
}

export const SCOUTS: readonly ScoutInfo[] = [
  { id: 'inside', name: 'Inside scout (Work Discovery)', reads: 'TDRF, JIRA, Mochi questions, Workspace metadata', finds: 'Where TLE staff lose time' },
  { id: 'product', name: 'Product scouts (one per app)', reads: 'Read-only totals from each app: Digivarsity Q1–Q9 today; CRM, UMS and LMS next', finds: 'Where learners, counsellors and employers drop off, and demand we can’t serve yet' },
  { id: 'market', name: 'Market Scout (M1–M9)', reads: 'Public sources only: regulators, tenders, competitors, employers, universities, reviews, the PW group', finds: 'New customers and programmes, and moves by others that could cost us learners' },
];

export const OUTSIDE_RULES: readonly string[] = [
  'Public sources only, following each site’s terms. Never logs in to anyone else’s system.',
  'No fake enquiries, and no posing as a learner to a competitor.',
  'Every signal carries its link and date; a person checks it before it is scored.',
  'Until the PW deal closes, PW and College Vidya are separate companies: nothing shared without Legal.',
  'Agents never contact universities, employers or government bodies. People do.',
];

export const PRIVACY_RULES: readonly string[] = [
  'Totals only. Groups under 5 people are hidden.',
  'No names, phone numbers or emails leave the database.',
  'Free text (chat questions) has long digit runs masked, and a person reviews it before it is shared.',
  'DPDP notice, DPO review, and copies deleted after 90 days.',
];

type Seed = Omit<Opportunity, 'parked'>;

const PWDU_READY = istTime(2027, 4, 1);
const AEDP_ROUND = istTime(2027, 6, 1);
const EMPLOYER_BUDGETS = istTime(2027, 4, 1);

const SEEDS: readonly Seed[] = [
  { id: 'never-sleeps', title: 'Digivarsity never sleeps', plain: 'Answer every learner within a minute, day or night, in Hindi or English, and book a callback for the next allowed hour.', kind: 'leak', scout: 'product', signals: ['Q1', 'Q2'], stage: 'scored', extraEnrolmentsPerMonth: 12, hoursSavedPerMonth: 0, confidence: 'estimated', risk: 'medium', buildPeopleDays: 10, runCostPerYear: 150_000, weeksToProof: 3 },
  { id: 'apply-followup', title: 'Apply follow-up', plain: 'Chase applicants we sent to a university portal who never finished.', kind: 'leak', scout: 'product', signals: ['Q3'], stage: 'scored', extraEnrolmentsPerMonth: 8, hoursSavedPerMonth: 0, confidence: 'estimated', risk: 'low', buildPeopleDays: 6, runCostPerYear: 60_000, weeksToProof: 3 },
  { id: 'employer-desk', title: 'Same-day employer desk', plain: 'Answer an employer the same day: their roles, matching programs, fee sponsorship and a candidate pool.', kind: 'leak', scout: 'product', signals: ['Q7', 'Q8'], stage: 'scored', extraEnrolmentsPerMonth: 15, hoursSavedPerMonth: 0, confidence: 'estimated', risk: 'medium', buildPeopleDays: 15, runCostPerYear: 120_000, weeksToProof: 3 },
  { id: 'content-qa', title: 'Nightly content QA', plain: 'Every night, check each program page for missing fees or stipend, duplicates, broken links and numbers that don’t match.', kind: 'leak', scout: 'product', signals: ['Q9'], stage: 'scored', extraEnrolmentsPerMonth: 4, hoursSavedPerMonth: 20, confidence: 'measured', risk: 'low', buildPeopleDays: 4, runCostPerYear: 24_000, weeksToProof: 1 },
  { id: 'hindi-disha', title: 'Disha in Hindi on every page', plain: 'Show the Hindi and Hinglish voice guide we already built on every page.', kind: 'leak', scout: 'product', signals: ['Q1', 'Q4'], stage: 'building', extraEnrolmentsPerMonth: 6, hoursSavedPerMonth: 0, confidence: 'estimated', risk: 'low', buildPeopleDays: 5, runCostPerYear: 90_000, weeksToProof: 2 },
  { id: 'programs-from-chat', title: 'New programs from unmet chat demand', plain: 'Turn questions the chatbot couldn’t answer into program ideas for partner universities.', kind: 'gap', scout: 'product', signals: ['Q4'], stage: 'spotted', extraEnrolmentsPerMonth: 10, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'medium', buildPeopleDays: 8, runCostPerYear: 30_000, weeksToProof: 10 },
  { id: 'notify-intakes', title: 'Open intakes early where demand waits', plain: 'Where many learners pressed “Notify me” on a closed admission, ask the university to open the intake sooner.', kind: 'gap', scout: 'product', signals: ['Q5'], stage: 'scored', extraEnrolmentsPerMonth: 5, hoursSavedPerMonth: 0, confidence: 'measured', risk: 'low', buildPeopleDays: 3, runCostPerYear: 12_000, weeksToProof: 4 },
  { id: 'pw-plan-b', title: 'PW Plan B pathway', plain: 'Offer work-integrated degrees to 12th-grade test-prep students who don’t get an engineering or medical seat.', kind: 'gap', scout: 'market', signals: [], watches: ['M8'], otherSources: ['PhysicsWallah learner base'], needsOutsideDecision: 'PhysicsWallah', stage: 'scored', extraEnrolmentsPerMonth: 40, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'high', buildPeopleDays: 25, runCostPerYear: 300_000, weeksToProof: 12 },
  { id: 'uni-doc-check', title: 'AI add-ons for partner universities', plain: 'Offer partner universities what we already run: the enrolment document check, Disha the voice guide, a 24×7 admissions reply and nightly content checks. A service; the degree stays theirs.', kind: 'bet', scout: 'market', signals: [], watches: ['M6', 'M3'], otherSources: ['Partner universities'], needsFinanceLine: 'Licence fee from universities', stage: 'scored', extraEnrolmentsPerMonth: 3, hoursSavedPerMonth: 0, confidence: 'estimated', risk: 'medium', buildPeopleDays: 12, runCostPerYear: 150_000, weeksToProof: 6 },
  { id: 'inside-scout', title: 'Work Discovery heat map', plain: 'Find where TLE departments lose time, and turn the top 3 into requests each month.', kind: 'leak', scout: 'inside', signals: [], otherSources: ['TDRF', 'JIRA', 'Mochi'], stage: 'board_pick', extraEnrolmentsPerMonth: 0, hoursSavedPerMonth: 120, confidence: 'estimated', risk: 'low', buildPeopleDays: 8, runCostPerYear: 40_000, weeksToProof: 4 },
  // ---- New business: the Outside-in paper's bets (sample numbers)
  { id: 'pwdu-kit', title: 'PW Digital University launch kit', plain: 'Get PW’s new online university ready for its first admissions: document check, a 24×7 helpdesk in Hindi and English, a degree + exam-prep timetable, then UMS and LMS.', kind: 'bet', scout: 'market', signals: [], watches: ['M8'], needsOutsideDecision: 'the PW deal to close and leadership', needsFinanceLine: 'Service or programme-management fee', windowCloses: PWDU_READY, stage: 'scored', extraEnrolmentsPerMonth: 0, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'high', buildPeopleDays: 30, runCostPerYear: 300_000, weeksToProof: 8 },
  { id: 'aedp-kit', title: 'Apprenticeship degrees, ready to run', plain: 'Give universities what UGC’s apprenticeship-embedded degrees need: employer matching, a logbook, stipend and contract tracking, and a credit report.', kind: 'bet', scout: 'market', signals: [], watches: ['M6', 'M2'], needsFinanceLine: 'Per-learner fee from the university or employer', windowCloses: AEDP_ROUND, stage: 'scored', extraEnrolmentsPerMonth: 4, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'medium', buildPeopleDays: 15, runCostPerYear: 120_000, weeksToProof: 6 },
  { id: 'employer-academies', title: 'Employer AI-skills academies', plain: 'Help employers short of AI skills train their own people: a skills check against their roles, a cohort proposal, sponsored degrees.', kind: 'bet', scout: 'market', signals: [], watches: ['M5', 'M1'], needsFinanceLine: 'Employer contract revenue', windowCloses: EMPLOYER_BUDGETS, stage: 'scored', extraEnrolmentsPerMonth: 6, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'medium', buildPeopleDays: 12, runCostPerYear: 100_000, weeksToProof: 4 },
  { id: 'internship-degree', title: 'Internship-to-degree pathway', plain: 'Invite PM Internship interns to keep interning and earn a work-integrated degree: a landing page, an eligibility check and a Hindi and English follow-up.', kind: 'bet', scout: 'market', signals: [], watches: ['M2', 'M1'], stage: 'scored', extraEnrolmentsPerMonth: 10, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'medium', buildPeopleDays: 6, runCostPerYear: 60_000, weeksToProof: 4 },
  { id: 'tender-desk', title: 'Tender desk', plain: 'Find every skilling and higher-education tender within two days, decide bid or no-bid each week, and start each proposal from our case files.', kind: 'bet', scout: 'market', signals: [], watches: ['M4'], needsFinanceLine: 'Tender or contract revenue', stage: 'scored', extraEnrolmentsPerMonth: 0, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'medium', buildPeopleDays: 8, runCostPerYear: 30_000, weeksToProof: 4 },
  // ---- Threats: scored as enrolments at risk, so the value is what we protect (sample numbers)
  { id: 'cv-overlap', title: 'Digivarsity overlaps College Vidya', plain: 'Inside the PW group, College Vidya does broad discovery. Sharpen Digivarsity now around work-integrated and employer-backed degrees.', kind: 'threat', scout: 'market', signals: [], watches: ['M8'], stage: 'scored', extraEnrolmentsPerMonth: 8, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'medium', buildPeopleDays: 5, runCostPerYear: 0, weeksToProof: 6 },
  { id: 'upgrad-scale', title: 'upGrad + Unacademy at scale', plain: 'Our biggest rival now runs test prep into degrees, as PW does. Compete on work-integration, employers and speed, not catalogue size.', kind: 'threat', scout: 'market', signals: [], watches: ['M3'], stage: 'scored', extraEnrolmentsPerMonth: 10, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'high', buildPeopleDays: 10, runCostPerYear: 50_000, weeksToProof: 8 },
  { id: 'new-wi-degrees', title: 'New work-integrated tech degrees', plain: 'Newer players court the same partner universities. Publish our learner outcomes and offer the apprenticeship-degree kit first.', kind: 'threat', scout: 'market', signals: [], watches: ['M3', 'M6'], stage: 'scored', extraEnrolmentsPerMonth: 5, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'medium', buildPeopleDays: 15, runCostPerYear: 0, weeksToProof: 8 },
  { id: 'ai-counsellors', title: 'AI counsellors become normal', plain: 'Other sites now answer applicants with AI. Measure Disha’s first reply and answer quality monthly, and keep the hand-over to a counsellor fast.', kind: 'threat', scout: 'market', signals: [], watches: ['M3', 'M7'], stage: 'scored', extraEnrolmentsPerMonth: 4, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'low', buildPeopleDays: 4, runCostPerYear: 20_000, weeksToProof: 2 },
  { id: 'rules-change', title: 'Online programme rules may change', plain: 'A single regulator may replace UGC, AICTE and NCTE. Policy watch tells Legal within 48 hours of any change.', kind: 'threat', scout: 'market', signals: [], watches: ['M2'], stage: 'spotted', extraEnrolmentsPerMonth: 0, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'medium', buildPeopleDays: 0, runCostPerYear: 0, weeksToProof: 12 },
];

export const OPPORTUNITIES: readonly Opportunity[] = SEEDS;
