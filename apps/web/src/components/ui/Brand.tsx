import type { CSSProperties } from 'react';

/**
 * The Edgeline mark, "the reading": one amber tick standing on one line. It is the app's own tick
 * scale reduced to a single reading, our estimate (amber) on the scale (the line).
 *
 * Construction (docs/DESIGN_SYSTEM.md, Brand mark): a 9 x 8 module grid. The line is 9 x 1 modules
 * along the bottom, the tick 2 x 7 modules standing on it, its left edge 5 modules in, so the reading
 * sits past the middle and the mark never reads as a symmetric up tack. Filled rectangles only.
 * The size is the mark's height (`--brand-mark-h`); a module is a whole pixel at 16 (2 px), 24 (3 px)
 * and 32 (4 px), so every edge is crisp.
 *
 * The line takes `currentColor`. The tick is `--color-accent`, or `currentColor` when `mono`.
 */
export const BRAND_GRID = { width: 9, height: 8 } as const;

export interface BrandMarkProps {
  /** Mark height in px. Use 16, 24 or 32 (whole-pixel modules). Default 16. */
  size?: 16 | 24 | 32;
  /** One colour: the tick takes currentColor too. */
  mono?: boolean;
  className?: string;
}

export function BrandMark({ size = 16, mono = false, className }: BrandMarkProps) {
  return (
    <svg
      className={['brand-mark', className].filter(Boolean).join(' ')}
      viewBox={`0 0 ${BRAND_GRID.width} ${BRAND_GRID.height}`}
      style={{ '--brand-mark-h': `${size}px` } as CSSProperties}
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
      data-mono={mono || undefined}
    >
      <rect className="brand-mark__line" x="0" y="7" width="9" height="1" />
      <rect className="brand-mark__tick" x="5" y="0" width="2" height="7" />
    </svg>
  );
}

export interface BrandLockupProps extends BrandMarkProps {
  /** Hide the wordmark (the rail). The mark alone is never announced. */
  markOnly?: boolean;
}

/**
 * Mark and wordmark. The wordmark is "Edgeline" in Instrument Serif 400 at 1.5 times the mark height,
 * "Edge" upright and "line" in the true italic, 4 modules (half the mark height) from the mark, the line
 * on the text baseline. The two spans touch with no space, so the accessible text is still "Edgeline".
 * The mark is decorative.
 */
export function BrandLockup({ size = 16, mono, markOnly = false, className }: BrandLockupProps) {
  return (
    <span className={['brand-lockup', className].filter(Boolean).join(' ')} style={{ '--brand-mark-h': `${size}px` } as CSSProperties}>
      <BrandMark size={size} mono={mono} />
      {markOnly ? null : (
        <span className="brand-lockup__word">
          Edge<span className="brand-lockup__accent">line</span>
        </span>
      )}
    </span>
  );
}
