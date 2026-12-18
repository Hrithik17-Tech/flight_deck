import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

export type Tone = 'neutral' | 'accent' | 'good' | 'warn' | 'bad' | 'memory' | 'wall' | 'person';

const TONE: Record<Tone, string> = {
  neutral: 'bg-surface-3 text-ink-2 border-line',
  accent: 'bg-accent-soft text-ink border-[color-mix(in_srgb,var(--accent)_35%,transparent)]',
  good: 'bg-[color-mix(in_srgb,var(--good)_14%,transparent)] text-good-ink border-[color-mix(in_srgb,var(--good)_35%,transparent)]',
  warn: 'bg-[color-mix(in_srgb,var(--warn)_18%,transparent)] text-warn-ink border-[color-mix(in_srgb,var(--warn)_45%,transparent)]',
  bad: 'bg-[color-mix(in_srgb,var(--bad)_12%,transparent)] text-bad-ink border-[color-mix(in_srgb,var(--bad)_35%,transparent)]',
  memory: 'bg-[color-mix(in_srgb,var(--memory)_12%,transparent)] text-ink border-[color-mix(in_srgb,var(--memory)_35%,transparent)]',
  wall: 'bg-[color-mix(in_srgb,var(--wall)_10%,transparent)] text-bad-ink border-[color-mix(in_srgb,var(--wall)_40%,transparent)] border-dashed',
  person: 'bg-[color-mix(in_srgb,var(--person)_12%,transparent)] text-ink border-[color-mix(in_srgb,var(--person)_35%,transparent)]',
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: Tone;
  icon?: ReactNode;
  /** A colour dot in front (any CSS colour). Identity colour never carries meaning alone: keep a word. */
  dot?: string;
  size?: 'sm' | 'md';
  /** Long text wraps onto a second line instead of being cut off with "…". For sentences, not labels. */
  wrap?: boolean;
}

export function Badge({ tone = 'neutral', icon, dot, size = 'sm', wrap, className, children, ...rest }: BadgeProps) {
  const height = size === 'sm' ? (wrap ? 'min-h-6 py-0.5 px-2.5 text-[12px]' : 'h-6 px-2.5 text-[12px]') : wrap ? 'min-h-7 py-1 px-3 text-[13px]' : 'h-7 px-3 text-[13px]';
  return (
    <span
      className={cn(
        'inline-flex max-w-full gap-1.5 border font-semibold',
        wrap ? 'items-start rounded-xl leading-snug' : 'items-center rounded-full whitespace-nowrap',
        height,
        TONE[tone],
        className,
      )}
      {...rest}
    >
      {dot && <span className={cn('h-2 w-2 shrink-0 rounded-full', wrap && 'mt-1')} style={{ background: dot }} aria-hidden="true" />}
      {icon && <span className={cn('inline-flex shrink-0', wrap && 'mt-0.5')}>{icon}</span>}
      <span className={wrap ? 'min-w-0 break-words' : 'truncate'}>{children}</span>
    </span>
  );
}

export function Dot({ color, pulse, className }: { color: string; pulse?: boolean; className?: string }) {
  return (
    <span className={cn('relative inline-flex h-2.5 w-2.5 shrink-0', className)} aria-hidden="true">
      {pulse && <span className="absolute inset-0 animate-ping rounded-full opacity-60" style={{ background: color }} />}
      <span className="relative inline-flex h-2.5 w-2.5 rounded-full" style={{ background: color }} />
    </span>
  );
}
