import type { CSSProperties } from 'react';

export interface SkeletonProps {
  width?: CSSProperties['width'];
  height?: CSSProperties['height'];
  radius?: CSSProperties['borderRadius'];
  /** Screen reader text. Omit for decorative rows inside an already-labelled loading area. */
  label?: string;
  className?: string;
}

export function Skeleton({ width = '100%', height = '1rem', radius, label, className }: SkeletonProps) {
  return (
    <span
      className={['skeleton', className ?? ''].join(' ')}
      style={{ width, height, borderRadius: radius }}
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}
