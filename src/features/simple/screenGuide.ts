import { normalizePath, OPPORTUNITY_RADAR_CONTEXT_PATH, OPPORTUNITY_RADAR_PATH, OPPORTUNITY_RADAR_UNDERSTAND_PATH } from '../../domain/screens';

/**
 * Simple view: a short, plain guide at the top of every screen, for people who are not technical.
 * Expert view shows "Under the hood" instead.
 */

export interface ScreenGuide {
  path: string;
  /** One sentence: what this page is for. */
  what: string;
  /** Two or three things to do here, in order. */
  steps: string[];
  /** Words on this page that need explaining. */
  words?: [string, string][];
}

const AGENT: [string, string] = ['Agent', 'an AI helper that does one job, like writing up a request or running tests.'];
const FLIGHT_CONTROL: [string, string] = ['Flight Control', 'the rulebook that passes work between people and agents. It is not AI.'];

export const SCREEN_GUIDES: readonly ScreenGuide[] = [
  {
    path: '/',
    what: 'Your day in one place: what needs you, and where your work has got to.',
    steps: ['Start with “Waiting for you”. Only these things need you today.', 'Below it, see where each piece of your work is and who it waits for.', 'Everything else moves on its own, day and night. Open the folded parts only if you are curious.'],
    words: [AGENT, FLIGHT_CONTROL],
  },
  {
    path: '/requests/board',
    what: 'Every request, from the first message to the day it goes live.',
    steps: ['Search or filter to find a request.', 'Open one to see where it is and who it waits for.', 'Press “New request” to ask for something.'],
    words: [['TDRF-1042', 'the request’s number, so everyone talks about the same thing.']],
  },
  {
    path: '/requests',
    what: 'Real requests and the team’s agents, and what they wait for.',
    steps: ['Press “New request” to ask FlightDeck for something.', 'Open a request to answer FlightDeck’s questions or approve its plan.', 'If your seat can’t decide something, the card says who can.'],
    words: [['Request', 'what you ask for. FlightDeck reads it, asks what it needs, plans it and hands it to the team’s agents.'], AGENT],
  },
  {
    path: '/requests/new',
    what: 'Ask FlightDeck for something real, the way you would message a colleague.',
    steps: ['Give it a short name.', 'Paste the requirement or describe it in your words.', 'Press “Send”, then answer its questions on the next page.'],
  },
  {
    path: '/requests/board/new',
    what: 'Ask for a change the way you would message a colleague.',
    steps: ['Write what you need in your own words. Several needs in one message is fine.', 'Phone numbers and other personal details are removed before anything is saved.', 'We show what we found: you tick what you want done.'],
    words: [['PII Shield', 'removes personal details, like phone numbers, automatically.']],
  },
  {
    path: '/requests/:id',
    what: 'One request, start to finish.',
    steps: ['The top shows how far it has got.', '“Right now” says who it waits for and what they need to do.', 'The full record of every message is folded below, if you want it.'],
    words: [['Yes point', 'a moment where a person must say yes before the work goes on.'], AGENT],
  },
  {
    path: '/approvals',
    what: 'Decisions that wait for you, the most urgent first.',
    steps: ['Open a card and read the short summary and anything attached.', 'Say yes or no, or answer the agent’s question.', 'You can never approve your own work: someone else always checks it.'],
    words: [['Ask the lead / manager / owner', 'how big the decision is: the bigger the risk, the more senior the person who says yes.']],
  },
  {
    path: '/crew',
    what: 'The agents (AI helpers) and the one job each of them does.',
    steps: ['Each card is one agent: its job, how busy it is and what it costs.', 'Agents never talk to each other directly. Flight Control passes the work.', 'Press Play on the map to watch one request go through the crew.'],
    words: [AGENT, ['Lane', 'a team area (Business, Build, Test, UAT). Walls keep some work apart.']],
  },
  {
    path: '/crew/agents/:id',
    what: 'One agent: what it does, what it may touch and how well it is doing.',
    steps: ['“Overview” says its job in one line and what it must never do.', 'Other tabs show its helpers, its budget and its recent work.', 'People who run agents can pause it from Controls.'],
    words: [AGENT],
  },
  {
    path: '/team',
    what: 'What our own developers have built so far, and what is still open.',
    steps: ['See each build and its real status today.', 'See which jobs in the pipeline it already covers.', 'Read the open questions and the answer we suggest.'],
  },
  {
    path: '/hangar',
    what: 'Build a new agent, one step at a time.',
    steps: ['Give it a name and one job.', 'Pick what it may read, do and spend.', 'It starts as a draft and is tested before it ever goes live.'],
    words: [AGENT],
  },
  {
    path: '/memory',
    what: 'What the agents know about our apps, code and data.',
    steps: ['Ask a question in plain words, for example what else uses a piece of data.', 'Click anything on the map to see what it connects to.', 'A lesson becomes a rule for every agent only after a tech lead approves it.'],
  },
  {
    path: '/budgets',
    what: 'How much each department spends on AI this month.',
    steps: ['Each card is one department: spent, left and the forecast.', 'Requests for more budget wait here for Finance.', 'Every agent also has a daily limit.'],
  },
  {
    path: '/rules',
    what: 'Who can do what, and who must say yes.',
    steps: ['“Who can do what” lists what each role may do.', 'Walls keep building and testing apart, so nobody checks their own work.', 'The calculator shows who must approve an action.'],
    words: [['Ask the lead / manager / owner', 'the bigger the risk, the more senior the person who says yes.']],
  },
  {
    path: '/controls',
    what: 'Switches that stop agents, or let them fix known problems on their own.',
    steps: ['Pause any agent, or one request, with one click.', 'Each switch lets an agent fix one known problem by itself, then tell people.', 'Nothing here deletes work: paused jobs wait where they are.'],
  },
  {
    path: '/automations',
    what: 'Let agents do routine jobs on their own, like rolling back a broken test build.',
    steps: ['See which automations are on, and what each one did.', 'Make a new one: pick when, what, and who hears about it.', 'Test it first. It changes nothing until you switch it on.'],
    words: [['Automation', 'a rule a person writes once: “when this happens, do that”.'], ['Test', 'a rehearsal: it says what it would do, and does nothing.']],
  },
  {
    path: '/audit',
    what: 'A record of everything people and agents did. Nothing can be deleted.',
    steps: ['Filter by person, agent or kind of action.', 'Safeguard events show when a privacy rule stepped in.', 'Download it if you need to share it.'],
  },
  {
    path: '/scoreboard',
    what: 'Are we getting faster and better? Before, now and the target.',
    steps: ['Each card compares where we started with where we are.', 'The value case shows cost against time saved.', 'Teams are compared, never individual people.'],
  },
  {
    path: '/roadmap',
    what: 'How the pipeline grows from one pilot to one app for the whole company.',
    steps: ['Four phases, from working next to TDRF and JIRA to replacing them.', 'Other departments join once their own pipeline is measured.', 'The folded parts list the details for each phase.'],
  },
  {
    path: '/architecture',
    what: 'A design for something new, before anyone builds it: the agent asks, you answer, the tech lead decides.',
    steps: ['Pick a request marked “Needs architect” and press Design it, or start a new design.', 'Answer the agent’s questions. The recommended answer is picked: change only what you disagree with.', 'When the document is ready, the tech lead approves it or asks for changes.'],
    words: [['Needs architect', 'the request asks for something new, like a new app or new tables, so it needs a design first.'], ['Readback', 'the agent lists what it understood, so you can correct it before it writes.'], ['H2', 'the yes point where the tech lead signs off the design.']],
  },
  {
    path: OPPORTUNITY_RADAR_PATH,
    what: 'Agents find new work for TLE; you decide what is worth building.',
    steps: ['Turn on autopilot: each morning the agents read the news and TLE’s own apps for ideas.', 'Check the new ideas: size the good ones, drop the rest.', 'Pick from the best ideas to build them.'],
    words: [['Autopilot', 'the agents looking for new work on their own, every morning.'], ['Size it', 'an agent estimates what an idea is worth; you set the final score.']],
  },
  {
    path: OPPORTUNITY_RADAR_CONTEXT_PATH,
    what: 'Teach the Radar’s agents how TLE works: what it is, how it runs, what we want to improve.',
    steps: ['Drop in documents you already have, or write a note: answer one topic question at a time.', 'Pin the basics (what TLE is, this year’s goals) so every agent job gets them.', 'Type a card’s title to see exactly what an agent would be told.'],
    words: [['Pinned', 'given to every agent job, whatever the card.'], ['Topic', 'the part of the business a note or file explains; it helps agents find it.']],
  },
  {
    path: OPPORTUNITY_RADAR_UNDERSTAND_PATH,
    what: 'How the Opportunity Radar works, on sample data: nothing here is saved.',
    steps: ['The radar shows every idea as a dot: pick one to see it.', 'Board members pick from this month’s three best ideas, or park one for next month.', 'Agents watch and draft; people decide. Each pick is built in two weeks and tested for 30 days.'],
    words: [['Leak', 'people we already reach but lose, like a learner who never gets a reply.'], ['Gap', 'demand we can’t serve yet, like a program nobody offers.'], ['New business', 'a new customer or new money found outside, like a university or a tender.'], ['Threat', 'a move by others that could cost us learners.']],
  },
];

/** The guide for a location. Detail pages (a request, an agent) get their own. */
export function guideForPath(pathname: string): ScreenGuide | undefined {
  const clean = normalizePath(pathname);
  if (/^\/requests\/(?!new$)[^/]+$/.test(clean)) return SCREEN_GUIDES.find((g) => g.path === '/requests/:id');
  if (/^\/crew\/agents\/[^/]+$/.test(clean)) return SCREEN_GUIDES.find((g) => g.path === '/crew/agents/:id');
  let best: ScreenGuide | undefined;
  for (const g of SCREEN_GUIDES) {
    if (g.path.includes(':')) continue;
    const hit = g.path === '/' ? clean === '/' : clean === g.path || clean.startsWith(`${g.path}/`);
    if (hit && (!best || g.path.length > best.path.length)) best = g;
  }
  return best;
}
