import { describe, expect, it } from 'vitest';
import { cleanField, isCommit, isConfidence, isVerdict, storyKey } from './memoryRules';

describe('cleaning a card before it leaves FlightDeck', () => {
  it('removes email addresses and phone numbers, and keeps it on one line', () => {
    expect(cleanField('Call +91 98765 43210 or asha@tle.example\nnow')).toBe('Call [number removed] or [email removed] now');
  });

  it('leaves money, years and counts alone', () => {
    expect(cleanField('₹14,000 per enrolment in 2027, 12 a month')).toBe('₹14,000 per enrolment in 2027, 12 a month');
  });
});

describe('what the app accepts back', () => {
  it('takes only well-formed verdicts, commits and confidence', () => {
    expect(isVerdict('partial')).toBe(true);
    expect(isVerdict('<b>')).toBe(false);
    expect(isCommit('wt-ba4af904c69d')).toBe(true);
    expect(isCommit('a b')).toBe(false);
    expect(isConfidence('checked')).toBe(true);
    expect(isConfidence('unconfirmed')).toBe(true);
    expect(isConfidence('sure')).toBe(false);
  });
});

describe('the story key the guide asks for', () => {
  it('is RADAR- and the first card’s id, made safe', () => {
    expect(storyKey([{ id: 'employer-desk', title: 'x', plain: '' }])).toBe('RADAR-employer-desk');
    expect(storyKey([{ id: 'a b/c', title: 'x', plain: '' }])).toBe('RADAR-a-b-c');
    expect(storyKey([{ title: 'x', plain: '' }])).toBeUndefined();
    expect(storyKey([])).toBeUndefined();
    expect(storyKey([{ id: '///', title: 'x', plain: '' }])).toBeUndefined();
  });
});
