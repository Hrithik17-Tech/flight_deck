import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerPoa, cancelPoa, decidePoa, loadPoaRequest, poaWaiting, raisePoaRequest, type PoaQuestion, type PoaWaitingItem } from '../../integrations/poaApi';
import { newlyWaiting } from './PoaWaiting';
import { clarifyItems, PoaQuestionCard, startPicked } from './PoaQuestionCard';
import { decisionLabel, isOver, kindLabel, needsWords, since, statusLabel, statusTone } from './poaWords';

function mockFetch(data: unknown = { ok: true }, status = 200) {
  const fn = vi.fn(async (_url: string, _init?: RequestInit) =>
    new Response(JSON.stringify(status < 400 ? { success: true, data } : { success: false, error: data }), { status, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

const scope: PoaQuestion = {
  id: 'ASK-1', source: 'team', kind: 'scope', prompt: 'What should we build now?', multi: true, allowText: true, context: {},
  who: 'The person who asked, or a product owner', canAnswer: true, people: [],
  options: [{ id: 'R-001', label: 'Orders', detail: 'MUST', suggested: false }, { id: 'R-002', label: 'Invoices', detail: 'MUST', suggested: true }],
};
const plan: PoaQuestion = {
  id: 'Q-plan-v1', source: 'gate', kind: 'plan_approval', prompt: 'Approve the plan', multi: false, allowText: true,
  context: { tasks: ['Orders API', 'Invoices UI'] }, who: 'A product owner or a tech lead (H2)', canAnswer: true, people: [],
  options: [{ id: 'approve', label: 'approve', detail: '', suggested: false }, { id: 'reject', label: 'reject', detail: '', suggested: false }],
};

describe('POA’s words', () => {
  it('names statuses, kinds and decisions plainly, and keeps unknown codes visible', () => {
    expect(statusLabel('AWAITING_PLAN_APPROVAL')).toBe('Plan waits for approval');
    expect(statusTone('AWAITING_SOMETHING_NEW')).toBe('person');
    expect(statusLabel('BRAND_NEW_STATE')).toBe('Brand new state');
    expect(kindLabel('arch_approval')).toBe('Approve the architecture');
    expect(decisionLabel('proceed_with_assumptions')).toBe('Go ahead with assumptions');
    expect(needsWords('reject') && needsWords('changes') && !needsWords('approve')).toBe(true);
    expect(isOver('CANCELLED') && !isOver('HANDED_OFF')).toBe(true);
    expect(since(new Date(Date.now() - 5 * 60_000).toISOString())).toBe('5 min ago');
  });
});

describe('requests to POA go through FlightDeck’s server only', () => {
  it('uses /api/poa with the person’s sign-in, never POA or Open WebUI directly', async () => {
    const f = mockFetch({ request: { requestId: 'RUN-AB12CD' } });
    await raisePoaRequest('OMS', 'Build an order management system');
    await answerPoa('RUN-AB12CD', 'ASK-1', ['R-001'], '');
    await decidePoa('RUN-AB12CD', 'Q-plan-v1', 'reject', 'Split the report task');
    await cancelPoa('RUN-AB12CD', 'test over');
    await loadPoaRequest('RUN-AB12CD', true);
    await poaWaiting();
    await poaWaiting(true);
    const urls = f.mock.calls.map((c) => c[0]);
    expect(urls).toEqual([
      '/api/poa/requests', '/api/poa/requests/RUN-AB12CD/answer', '/api/poa/requests/RUN-AB12CD/decide',
      '/api/poa/requests/RUN-AB12CD/cancel', '/api/poa/requests/RUN-AB12CD?fresh=1', '/api/poa/waiting', '/api/poa/waiting?fresh=1',
    ]);
    expect(JSON.parse(String(f.mock.calls[2]![1]!.body))).toEqual({ questionId: 'Q-plan-v1', decision: 'reject', note: 'Split the report task' });
  });

  it('hands the server’s refusal back in its words', async () => {
    mockFetch({ code: 'forbidden', message: 'A product owner or a tech lead (H2) decides this one.' }, 403);
    const r = await decidePoa('RUN-AB12CD', 'Q-plan-v1', 'approve', '');
    expect(r).toMatchObject({ ok: false, status: 403, message: 'A product owner or a tech lead (H2) decides this one.' });
  });
});

describe('a question from POA', () => {
  it('starts with what the person asked for ticked, POA’s extra suggestions not, and sends the person’s choices', async () => {
    const answer = vi.fn(async () => true);
    render(<PoaQuestionCard q={scope} busy={false} actions={{ answer, decide: vi.fn() }} />);
    expect(screen.getByRole('checkbox', { name: /Orders/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('checkbox', { name: /Invoices/ })).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(screen.getByRole('checkbox', { name: /Invoices/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    await waitFor(() => expect(answer).toHaveBeenCalledWith(scope, ['R-001', 'R-002'], ''));
    expect(startPicked({ ...scope, kind: 'existing' })).toEqual([]);
  });

  it('refuses to send nothing', async () => {
    const answer = vi.fn(async () => true);
    render(<PoaQuestionCard q={scope} busy={false} actions={{ answer, decide: vi.fn() }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Pick an option or write an answer.');
    expect(answer).not.toHaveBeenCalled();
  });

  it('shows a seat that cannot decide who does, with no live buttons', () => {
    render(<PoaQuestionCard q={{ ...plan, canAnswer: false }} busy={false} actions={{ answer: vi.fn(), decide: vi.fn() }} />);
    expect(screen.getByText(/Your seat can follow this, not decide it/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('asks for words before a rejection, and passes the plan’s note with an approval', async () => {
    const decide = vi.fn(async () => true);
    render(<PoaQuestionCard q={plan} busy={false} actions={{ answer: vi.fn(), decide }} />);
    expect(screen.getByText('2 tasks')).toBeInTheDocument();
    expect(screen.getByText('Invoices UI')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reject with feedback' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Say what should change');
    expect(decide).not.toHaveBeenCalled();
    fireEvent.change(screen.getByPlaceholderText(/Your words/), { target: { value: 'Fine for the pilot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(decide).toHaveBeenCalledWith(plan, 'approve', 'Fine for the pilot'));
  });

  it('gives each clarification its own answer and sends POA one line per answered id', async () => {
    const clarify: PoaQuestion = {
      id: 'Q-clarify-r1', source: 'gate', kind: 'clarification', prompt: 'Before planning, POA needs answers.', multi: false, allowText: true,
      who: 'The person who asked, or a product owner', canAnswer: true, people: [],
      options: [{ id: 'answer', label: 'answer', detail: '', suggested: false }, { id: 'proceed_with_assumptions', label: 'proceed_with_assumptions', detail: '', suggested: false }],
      context: {
        items: [
          { id: 'AMB-001', type: 'ambiguity', impact: 'HIGH', question: 'Who approves an order?', detail: 'Transitions are not defined.' },
          { id: 'AMB-002', type: 'ambiguity', impact: 'MEDIUM', question: 'How long are logs kept?', detail: '' },
          { id: 'MISS-001', impact: 'MEDIUM', question: 'WCAG level?' },
        ],
        blocking_reasons: ['AMB-001: Who approves an order?'],
        handled_by_poa: false,
      },
    };
    expect(clarifyItems(clarify).map((i) => [i.id, i.blocking])).toEqual([['AMB-001', true], ['AMB-002', false], ['MISS-001', false]]);
    const decide = vi.fn(async () => true);
    render(<PoaQuestionCard q={clarify} busy={false} actions={{ answer: vi.fn(), decide }} />);
    expect(screen.queryByText(/"id":"AMB-001"/)).toBeNull();                                  // never raw JSON
    expect(screen.getByText('Blocks planning')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send my answers' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Write your answers first.');
    fireEvent.change(screen.getByLabelText('Who approves an order?'), { target: { value: ' The store manager ' } });
    fireEvent.change(screen.getByLabelText('WCAG level?'), { target: { value: 'WCAG 2.1 AA' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send my answers' }));
    await waitFor(() => expect(decide).toHaveBeenCalledWith(clarify, 'answer', 'AMB-001: The store manager\nMISS-001: WCAG 2.1 AA'));
  });
});

describe('telling people what POA waits on them for', () => {
  const item = (requestId: string, id: string, kind = 'plan_approval'): PoaWaitingItem =>
    ({ requestId, title: 'Batch year on profile', status: 'AWAITING_PLAN_APPROVAL', askedBy: 'ASHA', id, kind, question: 'Approve the plan', who: 'H2' });

  it('announces only what started waiting since the last read, never what already waited when the app opened', () => {
    expect(newlyWaiting(null, [item('RUN-A1B2', 'Q-plan-v1')])).toBeNull();
    const before = new Set(['RUN-A1B2:ASK-1']);
    expect(newlyWaiting(before, [item('RUN-A1B2', 'ASK-1', 'scope')])).toBeNull();
    expect(newlyWaiting(before, [item('RUN-A1B2', 'ASK-1', 'scope'), item('RUN-A1B2', 'Q-plan-v1')])).toEqual({
      title: 'FlightDeck needs you: approve the plan', body: 'Batch year on profile (RUN-A1B2). It is in Approvals.',
    });
    expect(newlyWaiting(new Set(), [item('RUN-A1B2', 'Q-plan-v1'), item('RUN-C3D4', 'ASK-2', 'scope')])?.title).toBe('FlightDeck needs you on 2 things');
  });
});
