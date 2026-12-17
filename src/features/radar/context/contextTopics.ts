import type { ContextTopic } from '../../../integrations/contextApi';

/**
 * The business context's topics: the top of the agents' ontology. Each has the questions a subject
 * expert can answer in a sentence or two, so filling it in feels like an interview, not a form. Pure.
 */

export interface TopicInfo {
  id: ContextTopic;
  label: string;
  /** What belongs here, in a line. */
  plain: string;
  questions: readonly string[];
}

export const TOPIC_INFO: readonly TopicInfo[] = [
  { id: 'business', label: 'What TLE is', plain: 'The business in plain words: what it sells, to whom, and how it earns.', questions: ['What does TLE do, in two sentences?', 'How does TLE earn money?', 'What makes TLE different from others?'] },
  { id: 'offer', label: 'Programmes and products', plain: 'Degrees, courses, apps and services, and who each is for.', questions: ['Which programmes and products do we offer?', 'Which apps run them (Digivarsity, CRM, UMS, LMS)?', 'What does a learner or employer get?'] },
  { id: 'customers', label: 'Learners, employers and partners', plain: 'Who buys, who uses, who partners, and what each needs.', questions: ['Who are our learners, and why do they come?', 'Which employers work with us, and what do they ask for?', 'Which universities partner with us?'] },
  { id: 'process', label: 'How work runs', plain: 'The steps: enquiry to enrolment, employer request to placement, request to release.', questions: ['How does an enquiry become an enrolment, step by step?', 'Where do people wait, or redo work?', 'Which teams hand work to which?'] },
  { id: 'goals', label: 'Goals and what to improve', plain: 'This year’s targets, the problems that hurt most, and what better looks like.', questions: ['What are this year’s top goals?', 'What hurts most today?', 'What would make a big difference in 6 months?'] },
  { id: 'numbers', label: 'Numbers and rates', plain: 'The figures agents should use: rate card, volumes, conversion, costs.', questions: ['What is TLE’s share per enrolment?', 'How many enquiries and enrolments a month?', 'Which numbers does Finance count?'] },
  { id: 'rules', label: 'Rules and limits', plain: 'What we must and must not do: regulation, privacy, partners, brand.', questions: ['Which regulations apply (UGC, DPDP)?', 'What must agents never do or promise?', 'Who must say yes before something changes?'] },
  { id: 'words', label: 'Words we use', plain: 'Our terms and short forms, so agents read them the way we mean them.', questions: ['Which words or short forms do we use daily?', 'What do we call our stages and teams?'] },
  { id: 'other', label: 'Other', plain: 'Anything else worth knowing.', questions: [] },
];

export const TOPIC_LABEL: Readonly<Record<ContextTopic, string>> = Object.fromEntries(TOPIC_INFO.map((t) => [t.id, t.label])) as Record<ContextTopic, string>;

/** Topics with nothing yet, in the order an expert should fill them (Other never counts as missing). */
export function missingTopics(byTopic: Partial<Record<ContextTopic, number>>): TopicInfo[] {
  return TOPIC_INFO.filter((t) => t.id !== 'other' && !(byTopic[t.id] ?? 0));
}

/** "2.4 MB", "820 KB", "12 KB". */
export function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

/** "12,400 characters" as people say it: "about 2,000 words". */
export function fmtSize(chars: number): string {
  const words = Math.max(1, Math.round(chars / 6));
  return `about ${words.toLocaleString('en-IN')} ${words === 1 ? 'word' : 'words'}`;
}

/** What the file chooser offers. */
export const ACCEPT = '.pdf,.docx,.pptx,.xlsx,.csv,.txt,.md,.markdown,.json,.html,.htm';
