import type { KeyboardEvent } from 'react';
import { SECTORS } from '../../domain/market';
import { RING_BAND, RING_LABEL, SCOPE_R, sectorArc, type Blip, type BlipTone } from '../../domain/radarScope';

/** The radar drawing: six slices (where an idea came from), three rings (how close to being built), one dot per idea or loose signal. */

const C = 200;
const R = SCOPE_R;
const LABEL_R = 1.1;

function point(angleDeg: number, r: number): { x: number; y: number } {
  const a = (angleDeg * Math.PI) / 180;
  return { x: C + R * r * Math.sin(a), y: C - R * r * Math.cos(a) };
}

function wedge(a0: number, a1: number, r = 1): string {
  const p0 = point(a0, r);
  const p1 = point(a1, r);
  return `M${C},${C} L${p0.x},${p0.y} A${R * r},${R * r} 0 0 1 ${p1.x},${p1.y} Z`;
}

const FILL: Record<BlipTone, string> = { opportunity: 'var(--accent)', threat: 'var(--bad)', signal: 'var(--surface)' };

function SectorLabel({ index, label }: { index: number; label: string }) {
  const mid = index * 60 + 30;
  const p = point(mid, LABEL_R);
  const s = Math.sin((mid * Math.PI) / 180);
  const anchor = s > 0.2 ? 'start' : s < -0.2 ? 'end' : 'middle';
  return (
    <text x={p.x} y={p.y} textAnchor={anchor} dominantBaseline="middle" className="max-sm:hidden" fill="var(--ink-2)" fontSize={12} fontWeight={600}>
      {label}
    </text>
  );
}

function Sweep() {
  const steps = [0, 1, 2, 3, 4, 5];
  const tip = point(0, 1);
  return (
    <g pointerEvents="none">
      {steps.map((i) => <path key={i} d={wedge(-(i + 1) * 5, -i * 5)} fill="var(--accent)" opacity={0.09 - i * 0.014} />)}
      <line x1={C} y1={C} x2={tip.x} y2={tip.y} stroke="var(--accent)" strokeWidth={1.2} opacity={0.4} />
      <animateTransform attributeName="transform" type="rotate" from={`0 ${C} ${C}`} to={`360 ${C} ${C}`} dur="10s" repeatCount="indefinite" />
    </g>
  );
}

interface DotProps {
  blip: Blip;
  selected: boolean;
  onBoard: boolean;
  motionOn: boolean;
  onSelect: (id: string) => void;
}

function Dot({ blip, selected, onBoard, motionOn, onSelect }: DotProps) {
  const { x, y } = point(blip.angle, blip.r);
  const signal = blip.tone === 'signal';
  const pick = () => onSelect(blip.id);
  const onKey = (e: KeyboardEvent<SVGGElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick();
    }
  };
  const kind = signal ? 'Outside signal, not an idea yet' : blip.tone === 'threat' ? 'Threat' : 'Opportunity';
  return (
    <g role="button" tabIndex={0} aria-label={`${blip.label}. ${kind}.${onBoard ? ' On this month’s board.' : ''}`} aria-pressed={selected} onClick={pick} onKeyDown={onKey} className="group cursor-pointer outline-none" data-testid="radar-blip">
      <title>{blip.label}</title>
      {onBoard && (
        <circle cx={x} cy={y} r={blip.size + 4} fill="none" stroke="var(--accent)" strokeWidth={1.5} opacity={0.7}>
          {motionOn && <animate attributeName="r" values={`${blip.size + 3};${blip.size + 6};${blip.size + 3}`} dur="2.4s" repeatCount="indefinite" />}
        </circle>
      )}
      <circle cx={x} cy={y} r={blip.size} fill={FILL[blip.tone]} fillOpacity={signal ? 1 : 0.88} stroke={signal ? 'var(--ink-2)' : 'var(--surface)'} strokeWidth={signal ? 1.5 : 1} strokeDasharray={signal ? '2 2' : undefined} />
      {selected && <circle cx={x} cy={y} r={blip.size + 3} fill="none" stroke="var(--ink)" strokeWidth={2} />}
      <circle cx={x} cy={y} r={blip.size + 6} fill="none" stroke="var(--accent)" strokeWidth={2.5} strokeDasharray="3 2" className="opacity-0 group-focus-visible:opacity-100" />
      <circle cx={x} cy={y} r={Math.max(blip.size + 2, 12)} fill="transparent" />
    </g>
  );
}

interface ScopeSvgProps {
  blips: readonly Blip[];
  selectedId: string | undefined;
  boardIds: ReadonlySet<string>;
  motionOn: boolean;
  onSelect: (id: string) => void;
}

export function ScopeSvg({ blips, selectedId, boardIds, motionOn, onSelect }: ScopeSvgProps) {
  const rings = [RING_BAND.inner[1] + 0.02, RING_BAND.middle[1] + 0.02, 1];
  // Ring names sit on the line between Rules and Employers, the quietest edge of the picture.
  const ringText: [number, string][] = [
    [(RING_BAND.outer[0] + RING_BAND.outer[1]) / 2, RING_LABEL.outer],
    [(RING_BAND.middle[0] + RING_BAND.middle[1]) / 2, RING_LABEL.middle],
    [(RING_BAND.inner[0] + RING_BAND.inner[1]) / 2, 'Picked'],
  ];
  return (
    <svg viewBox="-56 0 500 400" className="h-auto w-full" role="group" aria-label="The opportunity radar: slices show where each idea came from, rings show how close it is to being built">
      {SECTORS.map((s, i) => {
        const [a0, a1] = sectorArc(s.id);
        return <path key={s.id} d={wedge(a0, a1)} fill={i % 2 === 0 ? 'var(--surface-2)' : 'var(--surface)'} stroke="var(--line)" strokeWidth={1} />;
      })}
      {rings.map((r) => <circle key={r} cx={C} cy={C} r={R * r} fill="none" stroke="var(--line-2)" strokeWidth={1} strokeDasharray={r < 1 ? '3 5' : undefined} />)}
      {ringText.map(([r, label]) => (
        <g key={label} className="max-sm:hidden" pointerEvents="none">
          <rect x={C - label.length * 2.9 - 5} y={C + R * r - 7} width={label.length * 5.8 + 10} height={14} rx={7} fill="var(--surface)" stroke="var(--line)" />
          <text x={C} y={C + R * r} textAnchor="middle" dominantBaseline="central" fill="var(--muted)" fontSize={9.5}>{label}</text>
        </g>
      ))}
      {motionOn && <Sweep />}
      <circle cx={C} cy={C} r={3} fill="var(--ink-2)" />
      {SECTORS.map((s, i) => <SectorLabel key={s.id} index={i} label={s.label} />)}
      {blips.map((b) => <Dot key={b.id} blip={b} selected={b.id === selectedId} onBoard={boardIds.has(b.id)} motionOn={motionOn} onSelect={onSelect} />)}
    </svg>
  );
}
