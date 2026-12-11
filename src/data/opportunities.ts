import type { Opportunity, OpportunityKind, ScoutId, SignalId } from '../domain/opportunity';

/**
 * Opportunity Radar sample data. The ten starter ideas and the nine Digivarsity signals come from
 * RADAR-SPEC.md; every number is made up until the baseline SQL is run.
 */

export const RADAR_SAMPLE_NOTE = 'Sample numbers until the baseline pull. The SQL for Q1–Q9 is ready; real figures replace these once it runs.';

export interface Signal {
  id: SignalId;
  label: string;
  kind: OpportunityKind;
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
  { id: 'outside', name: 'Outside scout (Digivarsity)', reads: 'Digivarsity signals Q1–Q9, plus public signals: job demand, regulator changes, competitor launches', finds: 'Where learners and employers drop off, and demand we can’t serve yet' },
];

export const PRIVACY_RULES: readonly string[] = [
  'Totals only. Groups under 5 people are hidden.',
  'No names, phone numbers or emails leave the database.',
  'Free text (chat questions) has long digit runs masked, and a person reviews it before it is shared.',
  'DPDP notice, DPO review, and copies deleted after 90 days.',
];

type Seed = Omit<Opportunity, 'otherSources' | 'parked' | 'needsOutsideDecision'> & Partial<Pick<Opportunity, 'otherSources' | 'needsOutsideDecision'>>;

const SEEDS: readonly Seed[] = [
  { id: 'never-sleeps', title: 'Digivarsity never sleeps', plain: 'Answer every learner within a minute, day or night, in Hindi or English, and book a callback for the next allowed hour.', kind: 'leak', scout: 'outside', signals: ['Q1', 'Q2'], stage: 'scored', extraEnrolmentsPerMonth: 12, hoursSavedPerMonth: 0, confidence: 'estimated', risk: 'medium', buildPeopleDays: 10, runCostPerYear: 150_000, weeksToProof: 3 },
  { id: 'apply-followup', title: 'Apply follow-up', plain: 'Chase applicants we sent to a university portal who never finished.', kind: 'leak', scout: 'outside', signals: ['Q3'], stage: 'scored', extraEnrolmentsPerMonth: 8, hoursSavedPerMonth: 0, confidence: 'estimated', risk: 'low', buildPeopleDays: 6, runCostPerYear: 60_000, weeksToProof: 3 },
  { id: 'employer-desk', title: 'Same-day employer desk', plain: 'Answer an employer the same day: their roles, matching programs, fee sponsorship and a candidate pool.', kind: 'leak', scout: 'outside', signals: ['Q7', 'Q8'], stage: 'scored', extraEnrolmentsPerMonth: 15, hoursSavedPerMonth: 0, confidence: 'estimated', risk: 'medium', buildPeopleDays: 15, runCostPerYear: 120_000, weeksToProof: 3 },
  { id: 'content-qa', title: 'Nightly content QA', plain: 'Every night, check each program page for missing fees or stipend, duplicates, broken links and numbers that don’t match.', kind: 'leak', scout: 'outside', signals: ['Q9'], stage: 'scored', extraEnrolmentsPerMonth: 4, hoursSavedPerMonth: 20, confidence: 'measured', risk: 'low', buildPeopleDays: 4, runCostPerYear: 24_000, weeksToProof: 1 },
  { id: 'hindi-disha', title: 'Disha in Hindi on every page', plain: 'Show the Hindi and Hinglish voice guide we already built on every page.', kind: 'leak', scout: 'outside', signals: ['Q1', 'Q4'], stage: 'building', extraEnrolmentsPerMonth: 6, hoursSavedPerMonth: 0, confidence: 'estimated', risk: 'low', buildPeopleDays: 5, runCostPerYear: 90_000, weeksToProof: 2 },
  { id: 'programs-from-chat', title: 'New programs from unmet chat demand', plain: 'Turn questions the chatbot couldn’t answer into program ideas for partner universities.', kind: 'gap', scout: 'outside', signals: ['Q4'], stage: 'spotted', extraEnrolmentsPerMonth: 10, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'medium', buildPeopleDays: 8, runCostPerYear: 30_000, weeksToProof: 10 },
  { id: 'notify-intakes', title: 'Open intakes early where demand waits', plain: 'Where many learners pressed “Notify me” on a closed admission, ask the university to open the intake sooner.', kind: 'gap', scout: 'outside', signals: ['Q5'], stage: 'scored', extraEnrolmentsPerMonth: 5, hoursSavedPerMonth: 0, confidence: 'measured', risk: 'low', buildPeopleDays: 3, runCostPerYear: 12_000, weeksToProof: 4 },
  { id: 'pw-plan-b', title: 'PW Plan B pathway', plain: 'Offer work-integrated degrees to 12th-grade test-prep students who don’t get an engineering or medical seat.', kind: 'gap', scout: 'outside', signals: [], otherSources: ['PhysicsWallah learner base'], needsOutsideDecision: 'PhysicsWallah', stage: 'scored', extraEnrolmentsPerMonth: 40, hoursSavedPerMonth: 0, confidence: 'hunch', risk: 'high', buildPeopleDays: 25, runCostPerYear: 300_000, weeksToProof: 12 },
  { id: 'uni-doc-check', title: 'University enrolment document check', plain: 'Sell our enrolment document check to partner universities as a paid add-on.', kind: 'gap', scout: 'outside', signals: [], otherSources: ['Partner universities'], stage: 'scored', extraEnrolmentsPerMonth: 3, hoursSavedPerMonth: 60, confidence: 'estimated', risk: 'medium', buildPeopleDays: 12, runCostPerYear: 150_000, weeksToProof: 6 },
  { id: 'inside-scout', title: 'Work Discovery heat map', plain: 'Find where TLE departments lose time, and turn the top 3 into requests each month.', kind: 'leak', scout: 'inside', signals: [], otherSources: ['TDRF', 'JIRA', 'Mochi'], stage: 'board_pick', extraEnrolmentsPerMonth: 0, hoursSavedPerMonth: 120, confidence: 'estimated', risk: 'low', buildPeopleDays: 8, runCostPerYear: 40_000, weeksToProof: 4 },
];

export const OPPORTUNITIES: readonly Opportunity[] = SEEDS;
