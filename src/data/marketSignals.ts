import type { MarketSignal } from '../domain/market';
import { istTime } from '../domain/time';

/**
 * What the Market Scout would have found on its first runs: real public news, checked on 15 Dec 2026
 * (sources in the Outside-in paper, section 11). Newest first. The ideas they feed carry sample scores.
 */
export const MARKET_SIGNALS: readonly MarketSignal[] = [
  {
    id: 'pw-deal', watch: 'M8', tone: 'watch', on: '1–2 Dec 2026', at: istTime(2026, 12, 2),
    headline: 'PW’s board approves buying 51% of TLE and 30% of College Vidya',
    means: 'Approved, not closed. Until it closes, no lane talks or data sharing with College Vidya without Legal.',
    sourceName: 'YourStory', sourceUrl: 'https://yourstory.com/2026/12/physicswallah-to-acquire-30-stake-college-vidya-rs-60-cr-51-teamlease-edtech-741-cr',
    ideaId: 'cv-overlap',
  },
  {
    id: 'teamlease-exit', watch: 'M8', tone: 'watch', on: '1 Dec 2026', at: istTime(2026, 12, 1),
    headline: 'TeamLease Services approves selling its TLE stake to the founder’s company',
    means: 'TLE is leaving the TeamLease group. Check what stays with us, such as access to TeamLease’s employer network.',
    sourceName: 'DSIJ', sourceUrl: 'https://insights.dsij.in/dsijarticledetail/teamlease-exits-edtech-business-in-two-stage-deal-can-portfolio-simplification-reverse-a-39-stock-slide',
  },
  {
    id: 'pwdu', watch: 'M8', tone: 'opportunity', on: '29 Oct 2026', at: istTime(2026, 10, 29),
    headline: 'Punjab notifies PW Digital University; first admissions expected July 2027',
    means: 'A close customer for admissions, UMS and LMS. Its systems must be ready by about April 2027.',
    sourceName: 'Entrepreneur India', sourceUrl: 'https://www.entrepreneurindia.com/blog/en/news/punjab-government-notifies-physicswallah-digital-university-in-patiala-pw-enters-formal-higher-education.61494',
    ideaId: 'pwdu-kit',
  },
  {
    id: 'upgrad', watch: 'M3', tone: 'threat', on: '1 Sep 2026', at: istTime(2026, 9, 1),
    headline: 'upGrad completes its purchase of Unacademy (about $200 million)',
    means: 'Our biggest rival now runs test prep into degrees, at a much larger scale.',
    sourceName: 'YourStory', sourceUrl: 'https://yourstory.com/2026/09/upgrad-unacademy-acquisition-usd-200-m-edtech',
    ideaId: 'upgrad-scale',
  },
  {
    id: 'orbit', watch: 'M3', tone: 'threat', on: '22 Aug 2026', at: istTime(2026, 8, 22),
    headline: 'KollegeApply launches Orbit, an AI admissions assistant',
    means: 'AI answers for applicants are becoming normal; Disha stays ahead only while it is better and faster.',
    sourceName: 'YourStory', sourceUrl: 'https://yourstory.com/2026/08/kollegeapply-orbit-bengaluru-simplify-ai-led-student-admissions',
    ideaId: 'ai-counsellors',
  },
  {
    id: 'vbsa', watch: 'M2', tone: 'watch', on: '17 Jul 2026', at: istTime(2026, 7, 17),
    headline: 'The VBSA Bill, one regulator for UGC, AICTE and NCTE, is still with a joint committee',
    means: 'Online programme rules may change. Policy watch tells Legal within 48 hours.',
    sourceName: 'Business Standard', sourceUrl: 'https://www.business-standard.com/india-news/vbsa-bill-explained-why-higher-education-regulator-plan-faces-pushback-126071700973_1.html',
    ideaId: 'rules-change',
  },
  {
    id: 'gcc-gap', watch: 'M1', tone: 'opportunity', on: '15 Jul 2026', at: istTime(2026, 7, 15),
    headline: 'GCCs report a 40% AI-skills gap and train their own staff',
    means: 'Employers will pay to build AI skills in people they already have.',
    sourceName: 'Business Today', sourceUrl: 'https://www.businesstoday.in/jobs/story/indias-gccs-face-a-40-ai-skills-gap-why-theyre-building-talent-from-within-instead-of-just-hiring-543090-2026-07-15',
    ideaId: 'employer-academies',
  },
  {
    id: 'sidh-rfp', watch: 'M4', tone: 'opportunity', on: '8 Jun 2026', at: istTime(2026, 6, 8), missed: true,
    headline: 'NSDC RFP for the Skill India Digital Hub platform',
    means: 'Closed before anyone was watching. Tender watch would have found it within two days.',
    // The file name on NSDC's server is itself percent-encoded, so %2520 is right (checked: 200 PDF; %20 gives 404).
    sourceName: 'NSDC', sourceUrl: 'https://api1.nsdcindia.org//system/files/2026-07/RFP_SIDH_V1%2520%25281%2529.pdf',
    ideaId: 'tender-desk',
  },
  {
    id: 'aedp-odisha', watch: 'M6', tone: 'opportunity', on: '29 May 2026', at: istTime(2026, 5, 29),
    headline: 'Odisha opens apprenticeship-embedded degree admissions for 2026–27',
    means: 'Universities now need employers, logbooks, stipends and credit mapping: TLE’s home ground.',
    sourceName: 'Odisha Higher Education', sourceUrl: 'https://inpr.odisha.gov.in/sites/default/files/2026-05/News_HE_29052026EEEE.pdf',
    ideaId: 'aedp-kit',
  },
  {
    id: 'pmis', watch: 'M2', tone: 'opportunity', on: '17 Mar 2026', at: istTime(2026, 3, 17),
    headline: 'PM Internship stipend raised to ₹9,000 a month; 7,292 interns left early',
    means: 'Young people already at work who could earn a work-integrated degree while they intern.',
    sourceName: 'Business Standard', sourceUrl: 'https://www.business-standard.com/finance/personal-finance/pm-internship-scheme-sees-7-292-exits-stipend-raised-to-9-000-a-month-126031700550_1.html',
    ideaId: 'internship-degree',
  },
  {
    id: 'wi-degrees', watch: 'M3', tone: 'threat', on: '2026', at: istTime(2026, 1, 1),
    headline: 'Applicants compare new work-integrated tech degrees: Scaler, Newton School, NIAT',
    means: 'They partner with universities as TLE does, and own the “work-integrated” story for tech.',
    sourceName: 'College Simplified', sourceUrl: 'https://www.collegesimplified.in/blogs/next-gen-tech-degrees-india-why-students-are-comparing-scaler-newton-school-and-niat-in-2026',
    ideaId: 'new-wi-degrees',
  },
  {
    id: 'ugc-online-list', watch: 'M6', tone: 'opportunity', on: '2025–26 session', at: istTime(2025, 7, 1),
    headline: 'UGC’s yearly list of institutions allowed to run online programmes',
    means: 'Each newly listed university is a lead for our AI add-ons and programme management.',
    sourceName: 'Careers360', sourceUrl: 'https://news.careers360.com/ugc-approves-101-universities-20-category-1-institutions-odl-113-online-courses-academic-session-2025-26/amp',
    ideaId: 'uni-doc-check',
  },
];
