import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PoaQuestion } from '../../integrations/poaApi';
import { mockupsOf, PoaQuestionCard } from './PoaQuestionCard';

const SIGNED = 'https://poa.example.com/v1/mockups/R-1/img1a0001?exp=1&sig=ab';
const review: PoaQuestion = {
  id: 'ASK-9', source: 'team', kind: 'ui_review', prompt: 'The screens for Leave are ready: 2 mockup(s).', multi: false, allowText: true,
  who: 'The person who asked', canAnswer: true, people: [],
  context: { version: 1, notes: 'Kept the portal colours.', images: [
    { id: 'img1a0001', screen: 'Leave list', file: 'a.jpg', url: SIGNED },
    { id: 'img1b0001', screen: 'Apply', file: 'b.jpg', url: 'https://evil.example.com/x.jpg' }] },
  options: [{ id: 'approve', label: 'Approve the screens', detail: '', suggested: false },
    { id: 'changes', label: 'Ask for changes', detail: '', suggested: false }],
};

describe('UI mockups in a question', () => {
  it('show POA’s signed images with their screen names, and nothing from elsewhere', () => {
    expect(mockupsOf(review)?.images.map((i) => i.url)).toEqual([SIGNED, '']);
    render(<PoaQuestionCard q={review} busy={false} actions={{ answer: vi.fn(), decide: vi.fn() }} />);
    expect(screen.getByAltText('Mockup: Leave list')).toHaveAttribute('src', SIGNED);
    expect(screen.queryByAltText('Mockup: Apply')).toBeNull();
    expect(screen.getByText('Image not available')).toBeInTheDocument();
    expect(screen.getByText('Kept the portal colours.')).toBeInTheDocument();
  });

  it('need words before asking for changes', () => {
    const answer = vi.fn(async () => true);
    render(<PoaQuestionCard q={review} busy={false} actions={{ answer, decide: vi.fn() }} />);
    fireEvent.click(screen.getByRole('radio', { name: /Ask for changes/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Say what should change');
    expect(answer).not.toHaveBeenCalled();
  });
});
