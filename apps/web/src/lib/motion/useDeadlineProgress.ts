import { useState } from 'react';

export interface DeadlineProgress {
  /** Milliseconds left, 0 at or after the deadline. */
  remainingMs: number;
  /** Share of the window left, 1 to 0. */
  fraction: number;
  /** Negative CSS animation-delay that starts a windowMs drain at the right point, e.g. "-3200ms". */
  delay: string;
}

/**
 * Pure: where a draining line stands for a deadline. A line animated over windowMs with this negative
 * delay shows exactly the time left, so it never restarts on re-render. Read only: it never moves
 * the deadline.
 */
export function deadlineProgress(deadlineMs: number, windowMs: number, nowMs: number): DeadlineProgress {
  const win = Math.max(1, windowMs);
  const remainingMs = Math.max(0, Math.min(win, deadlineMs - nowMs));
  const elapsed = win - remainingMs;
  return { remainingMs, fraction: remainingMs / win, delay: `-${Math.round(elapsed)}ms` };
}

/**
 * Deadline progress, sampled when the component mounts or the deadline changes (no timer: the CSS
 * animation does the moving, so the line never restarts on re-render).
 */
export function useDeadlineProgress(deadlineMs: number, windowMs: number): DeadlineProgress {
  const [sample, setSample] = useState(() => ({ key: deadlineMs, now: Date.now() }));
  if (sample.key !== deadlineMs) setSample({ key: deadlineMs, now: Date.now() });
  const now = sample.key === deadlineMs ? sample.now : Date.now();
  return deadlineProgress(deadlineMs, windowMs, now);
}
