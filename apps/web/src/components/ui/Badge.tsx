import { useEffect, useRef } from 'react';
import { useMotionPreference } from '../../lib/motion/preference';
import { DUR, EASE } from '../../lib/motion/tokens';

export interface BadgeProps {
  count: number;
  /** Spoken label, e.g. "picks waiting". Read as "3 picks waiting". */
  label: string;
  /** Largest number shown; above it the badge says "max+" (the label still has the full count). Bars pass 9. */
  max?: number;
  /** An unread state: a 6 px amber dot instead of a number pill. */
  dot?: boolean;
  /** The parent already says the count in its own name: hide the whole badge from screen readers. */
  decorative?: boolean;
  className?: string;
}

/**
 * Small count bubble: neutral glass with a mono number, hidden at zero. The number is always paired
 * with a spoken label. On a change the number pops once (scale 0.85 to 1 and a fade, --dur-fast).
 * It never loops or pulses.
 */
export function Badge({ count, label, max = 99, dot = false, decorative = false, className }: BadgeProps) {
  const numRef = useRef<HTMLSpanElement>(null);
  const prev = useRef(count);
  const motion = useMotionPreference();

  useEffect(() => {
    if (prev.current === count) return;
    prev.current = count;
    const el = numRef.current;
    if (!el || motion === 'reduced' || typeof el.animate !== 'function') return;
    el.animate(
      [
        { transform: 'scale(0.85)', opacity: 0 },
        { transform: 'none', opacity: 1 },
      ],
      { duration: DUR.fast, easing: EASE.out },
    );
  }, [count, motion]);

  if (count <= 0) return null;
  const shown = count > max ? `${max}+` : String(count);
  if (dot) {
    return (
      <span className={['badge', 'badge--dot', className ?? ''].filter(Boolean).join(' ')}>
        <span className="visually-hidden">{`${count} ${label}`}</span>
      </span>
    );
  }
  return (
    <span className={['badge', className ?? ''].filter(Boolean).join(' ')} aria-hidden={decorative || undefined}>
      <span ref={numRef} className="badge__num" aria-hidden="true">
        {shown}
      </span>
      {decorative ? null : <span className="visually-hidden">{`${count} ${label}`}</span>}
    </span>
  );
}
