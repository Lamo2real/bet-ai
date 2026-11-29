import type { HTMLAttributes, ReactNode } from 'react';

export type ChipVariant = 'glass' | 'accent' | 'outline' | 'danger';

export interface ChipProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: ChipVariant;
  icon?: ReactNode;
  /** Mono uppercase label (for short codes like DEMO DATA). */
  mono?: boolean;
  children: ReactNode;
}

/** Pill label. glass = quiet, accent = solid orange, danger = stop state. */
export function Chip({ variant = 'glass', icon, mono = true, className, children, ...rest }: ChipProps) {
  return (
    <span className={['chip', `chip--${variant}`, mono ? 'chip--mono' : '', className ?? ''].join(' ')} {...rest}>
      {icon ? <span className="chip__icon">{icon}</span> : null}
      <span>{children}</span>
    </span>
  );
}
