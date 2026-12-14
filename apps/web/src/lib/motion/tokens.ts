/**
 * Motion tokens for code that animates with the Web Animations API.
 * Mirrors src/styles/tokens.css (design system 8.2). Keep the two in sync.
 */
export const DUR = {
  instant: 80,
  fast: 140,
  base: 220,
  move: 280,
  slow: 380,
  bloom: 120,
  exit: 140,
  fadeReduced: 120,
  loop: 1600,
  spin: 900,
} as const;

export const EASE = {
  out: 'cubic-bezier(0.16, 1, 0.3, 1)',
  exit: 'cubic-bezier(0.4, 0, 1, 1)',
  standard: 'cubic-bezier(0.2, 0, 0, 1)',
  linear: 'linear',
} as const;

export const RISE = { sm: 4, md: 8, lg: 16 } as const;

export const STAGGER_STEP = 40;
export const STAGGER_CAP = 200;

/** Delay for the i-th item of a staggered list: min(i * 40, 200) ms. At most 6 items move. */
export function staggerDelay(index: number): number {
  return Math.min(Math.max(0, index) * STAGGER_STEP, STAGGER_CAP);
}

/** Exit duration for an entrance of `enterMs`: exits run at 60 percent. */
export function exitDuration(enterMs: number): number {
  return Math.round(enterMs * 0.6);
}
