import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PoaEvent, PoaQuestion, PoaUpdate } from '../../integrations/poaApi';
import { alreadyWaiting, updatesNote } from './PoaWaiting';
import { HistoryList, Journey, NextUp, Outcome, WaitingOn } from './PoaTracking';
import { historyText, JOURNEY, journeyIndex, lastFeedback } from './poaWords';

const ev = (n: number, over: Partial<PoaEvent>): PoaEvent => ({
  id: n, requestId: 'RUN-AB12CD', at: `2026-12-22T0${n}:00:00Z`, actorId: null, actorName: 'FlightDeck', kind: 'moved', questionKind: '', question: '',
  decision: '', note: '', ...over,
});
const q = (over: Partial<PoaQuestion>): PoaQuestion => ({
  id: 'Q-plan-v1', source: 'gate', kind: 'plan_approval', prompt: 'Approve the plan', options: [], multi: false, allowText: true, context: {},
  who: 'A product owner or a tech lead (H2)', canAnswer: false, people: ['Rohan Iyer', 'Farah Khan'], ...over,
});

describe('where a request is, for the person who asked', () => {
  it('puts every POA status in one of six steps, and a cancelled request at the step it reached', () => {
    expect(JOURNEY.map((s) => s.label)).toEqual(['Asked', 'Understood', 'Plan approved', 'Built', 'Checked', 'Delivered']);
    expect(journeyIndex('INTAKE_DONE')).toBe(0);
    expect(journeyIndex('AWAITING_REQUESTER')).toBe(1);
    expect(journeyIndex('AWAITING_PLAN_APPROVAL')).toBe(2);
    expect(journeyIndex('HANDED_OFF')).toBe(3);
    expect(journeyIndex('DEPLOYED')).toBe(5);
    expect(journeyIndex('CANCELLED', 'AWAITING_PLAN_APPROVAL')).toBe(2);
  });

  it('shows the step it is in, and what happens now and next with who acts', () => {
    render(<><Journey status="AWAITING_PLAN_APPROVAL" history={[]} /><NextUp status="AWAITING_PLAN_APPROVAL" history={[]} /></>);
    expect(screen.getByText('Plan approved').closest('li')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByTestId('poa-next-up')).toHaveTextContent(/Now · Plan approved\..*product owner or a tech lead approves the plan/);
    expect(screen.getByTestId('poa-next-up')).toHaveTextContent(/Next · Built\./);
  });

  it('names who it waits on, and says “you” for the person looking', () => {
    render(<WaitingOn questions={[q({}), q({ id: 'ASK-1', kind: 'scope', people: ['Asha Menon', 'Rohan Iyer'], canAnswer: true, who: 'The person who asked, or a product owner' })]} me="Asha Menon" />);
    const list = screen.getByTestId('poa-waiting-on');
    expect(list).toHaveTextContent('Approve the plan:waits on Rohan Iyer, Farah Khan');
    expect(list).toHaveTextContent('What to build:waits on you, Rohan Iyer');
  });

  it('shows who cancelled and why', () => {
    render(<Outcome status="CANCELLED" history={[ev(1, { kind: 'raised', actorName: 'Asha Menon' }), ev(2, { kind: 'cancelled', actorName: 'Rohan Iyer', note: 'Duplicate of RUN-OLD1' })]} />);
    expect(screen.getByTestId('poa-cancelled')).toHaveTextContent(/Cancelled by Rohan Iyer/);
    expect(screen.getByTestId('poa-cancelled')).toHaveTextContent('Reason: Duplicate of RUN-OLD1');
  });

  it('shows the feedback of a rejected plan until the plan is approved', () => {
    const rejected = [ev(1, { kind: 'decided', actorName: 'Farah Khan', questionKind: 'plan_approval', decision: 'reject', note: 'Split payments out' })];
    const { rerender } = render(<Outcome status="AWAITING_PLAN_APPROVAL" history={rejected} />);
    expect(screen.getByTestId('poa-feedback')).toHaveTextContent('Farah Khan rejected “Approve the plan”');
    expect(screen.getByTestId('poa-feedback')).toHaveTextContent('Split payments out');
    rerender(<Outcome status="HANDED_OFF" history={[...rejected, ev(2, { kind: 'decided', actorName: 'Rohan Iyer', questionKind: 'plan_approval', decision: 'approve' })]} />);
    expect(screen.queryByTestId('poa-feedback')).toBeNull();
    expect(lastFeedback(rejected)?.note).toBe('Split payments out');
  });

  it('tells the history in plain words, newest first, without saying POA', () => {
    const h = [ev(1, { kind: 'raised', actorName: 'Asha Menon' }), ev(2, { kind: 'moved', decision: 'AWAITING_PLAN_APPROVAL' }),
      ev(3, { kind: 'decided', actorName: 'Rohan Iyer', questionKind: 'plan_approval', decision: 'approve', note: 'Go' })];
    render(<HistoryList history={h} />);
    const items = screen.getByTestId('poa-history').querySelectorAll('li');
    expect(items[0]).toHaveTextContent('Rohan Iyer approved “Approve the plan”');
    expect(items[1]).toHaveTextContent('FlightDeck: Plan waits for approval');
    expect(items[2]).toHaveTextContent('Asha Menon sent the request to FlightDeck');
    expect(screen.getByTestId('poa-history')).not.toHaveTextContent(/\bPOA\b/);
    expect(historyText(ev(4, { kind: 'answered', actorName: 'Asha', questionKind: 'scope', decision: 'Invoices', note: 'first' })).detail).toBe('Invoices · first');
  });
});

describe('telling people', () => {
  const upd = (over: Partial<PoaUpdate>): PoaUpdate => ({ ...ev(5, {}), title: 'OMS', ...over });

  it('tells the person who asked when someone decides on, or cancels, their request', () => {
    expect(updatesNote([])).toBeNull();
    expect(updatesNote([upd({ kind: 'decided', actorName: 'Farah Khan', questionKind: 'plan_approval', decision: 'reject', note: 'Split payments out' })])).toEqual({
      tone: 'warn', title: 'Your request: Farah Khan rejected “Approve the plan”', body: 'OMS (RUN-AB12CD). Split payments out',
    });
    expect(updatesNote([upd({ kind: 'cancelled', actorName: 'Rohan Iyer', decision: 'cancel', note: 'Duplicate' })])?.body).toContain('Reason: Duplicate');
    expect(updatesNote([upd({ kind: 'decided', decision: 'approve', actorName: 'Rohan Iyer', questionKind: 'plan_approval' })])?.tone).toBe('good');
    expect(updatesNote([upd({}), upd({ id: 6, requestId: 'RUN-CD34EF' })])?.title).toBe('2 updates on 2 of your requests');
  });

  it('reminds people at sign-in of what already waits on them', () => {
    expect(alreadyWaiting([])).toBeNull();
    const item = { requestId: 'RUN-AB12CD', title: 'OMS', status: 'AWAITING_PLAN_APPROVAL', askedBy: 'Asha Menon', id: 'Q-plan-v1', kind: 'plan_approval', question: 'Approve', who: '' };
    expect(alreadyWaiting([item])).toEqual({ title: 'Waiting for you: approve the plan', body: 'OMS (RUN-AB12CD), asked by Asha Menon. It is in Approvals.' });
    expect(alreadyWaiting([item, { ...item, id: 'ASK-1' }])?.title).toBe('2 things in your requests wait for you');
  });
});
