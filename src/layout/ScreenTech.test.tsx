import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { KEYS, readJson } from '../store/persist';
import { useStore } from '../store/useStore';
import { ScreenTech } from './ScreenTech';

const show = (path: string) => render(<MemoryRouter initialEntries={[path]}><ScreenTech /></MemoryRouter>);
const toggle = () => screen.getByRole('button', { name: /Under the hood/ });

describe('Under the hood panel', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useStore.setState((s) => ({ prefs: { ...s.prefs, depth: 'expert', techOpen: true } }));
  });

  it('starts open, folds to its header and opens again', () => {
    show('/approvals');
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Runs on')).toBeTruthy();

    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Runs on')).toBeNull();
    expect(screen.getByRole('region', { name: 'Under the hood' })).toBeTruthy();

    fireEvent.click(toggle());
    expect(screen.getByText('Runs on')).toBeTruthy();
  });

  it('stays folded on other screens and is saved for the next visit', () => {
    const first = show('/approvals');
    fireEvent.click(toggle());
    first.unmount();

    show('/budgets');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(readJson<{ techOpen: boolean }>(KEYS.prefs)?.techOpen).toBe(false);
  });

  it('is not shown in Simple view', () => {
    useStore.setState((s) => ({ prefs: { ...s.prefs, depth: 'simple' } }));
    show('/approvals');
    expect(screen.queryByRole('region', { name: 'Under the hood' })).toBeNull();
  });
});
