import type { CSSProperties } from 'react';
import { useDeadlineProgress } from '../../lib/motion/useDeadlineProgress';
import { useMotionPreference } from '../../lib/motion/preference';

export interface TimeLeftLineProps {
  /** Epoch ms when the window ends (read only: the line never moves the deadline). */
  deadline?: number;
  /** Length of the whole window in ms. With a deadline, how long the line is when full. */
  windowMs: number;
  /** Pause the drain (only for a duration this line owns, never for a deadline). */
  paused?: boolean;
  className?: string;
}

/**
 * A 2 px aria-hidden hairline that drains with scaleX over linear time. With a deadline it starts at
 * the right point through a negative animation-delay, so a re-render never restarts it. Static (full,
 * no movement) under reduced motion: the words next to it carry the time left.
 */
export function TimeLeftLine({ deadline, windowMs, paused = false, className }: TimeLeftLineProps) {
  const motion = useMotionPreference();
  // Sampled once per deadline: the CSS animation does the moving. Without a deadline the line owns
  // its duration and starts full.
  const sampled = useDeadlineProgress(deadline ?? 0, windowMs);
  const progress = deadline !== undefined ? sampled : null;
  const style = {
    '--tll-window': `${Math.max(1, windowMs)}ms`,
    '--tll-delay': progress ? progress.delay : '0ms',
  } as CSSProperties;
  return (
    <span
      aria-hidden="true"
      className={['time-left', className ?? ''].join(' ')}
      data-static={motion === 'reduced' ? '' : undefined}
      data-paused={paused && deadline === undefined ? '' : undefined}
      style={style}
    >
      <span className="time-left__fill" />
    </span>
  );
}
