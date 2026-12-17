import type { CSSProperties } from 'react';

/** Corner of the shape the placeholder stands in for, mapped to a radius token. */
export type SkeletonRadius = 'text' | 'figure' | 'meter' | 'card' | 'tile' | 'panel' | 'pill';

const RADIUS: Record<SkeletonRadius, string> = {
  text: 'var(--skeleton-radius-text)',
  figure: 'var(--skeleton-radius-figure)',
  meter: 'var(--meter-radius)',
  card: 'var(--radius-sm)',
  tile: 'var(--radius-md)',
  panel: 'var(--radius-xl)',
  pill: 'var(--radius-pill)',
};

export interface SkeletonProps {
  width?: CSSProperties['width'];
  height?: CSSProperties['height'];
  radius?: SkeletonRadius;
  /**
   * line (default): one text line. block: a free box. card-rec: the shape of a pick card (title, two
   * meter rows and a 56 px odds block on the right), so content replaces it at the same size.
   */
  shape?: 'line' | 'block' | 'card-rec';
  /** Screen reader text. Omit for decorative rows inside an already-labelled loading area. */
  label?: string;
  className?: string;
}

/**
 * Loading placeholder: a static --skeleton-base fill plus one soft band that moves across it
 * (transform only, contained paint). Reduced motion: no band, the fill stays.
 */
export function Skeleton({ width = '100%', height, radius, shape = 'line', label, className }: SkeletonProps) {
  const a11y = {
    role: label ? 'status' : undefined,
    'aria-label': label,
    'aria-hidden': label ? undefined : true,
  } as const;
  if (shape === 'card-rec') {
    return (
      <span className={['skeleton-rec', className ?? ''].join(' ')} style={{ width }} {...a11y}>
        <span className="skeleton-rec__main">
          <span className="skeleton" style={{ width: '70%', height: '1.25rem' }} />
          <span className="skeleton" style={{ width: '45%', height: '0.875rem' }} />
          <span className="skeleton skeleton--meter" />
          <span className="skeleton skeleton--meter" style={{ width: '80%' }} />
        </span>
        <span className="skeleton skeleton--odds" />
      </span>
    );
  }
  return (
    <span
      className={['skeleton', `skeleton--${shape}`, className ?? ''].join(' ')}
      style={{ width, height: height ?? (shape === 'line' ? '1rem' : '4rem'), borderRadius: radius ? RADIUS[radius] : undefined }}
      {...a11y}
    />
  );
}
