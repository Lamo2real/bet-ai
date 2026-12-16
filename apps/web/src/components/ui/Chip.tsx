import type { HTMLAttributes, ReactNode } from 'react';

/**
 * glass = quiet, accent = amber rim (never a solid orange fill), outline = quieter still,
 * danger = stop state, checking = the reserved slot shown before the mode is known (dashed rim, same size).
 */
export type ChipVariant = 'glass' | 'accent' | 'outline' | 'danger' | 'checking';

export interface ChipProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: ChipVariant;
  icon?: ReactNode;
  /** Figure label (short codes, counts): Geist with tabular figures. Sentence case. */
  figure?: boolean;
  /** Small capitals: allowed only on the PAPER and DEMO chips. */
  caps?: boolean;
  children: ReactNode;
}

/** Pill label with an optional icon. Sentence case except the PAPER and DEMO chips (caps). */
export function Chip({ variant = 'glass', icon, figure = true, caps = false, className, children, ...rest }: ChipProps) {
  return (
    <span
      className={['chip', `chip--${variant}`, figure ? 'chip--figure' : '', caps ? 'chip--caps' : '', className ?? ''].filter(Boolean).join(' ')}
      {...rest}
    >
      {icon ? <span className="chip__icon">{icon}</span> : null}
      <span>{children}</span>
    </span>
  );
}
