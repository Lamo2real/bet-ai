import type { ReactNode } from 'react';
import {
  CircleCheck,
  CircleDashed,
  CircleX,
  Clock,
  Info,
  Sparkles,
  TriangleExclamationPoint,
} from 'lucide-react';

/** expected: a neutral "waiting for it" state (clock icon), e.g. a result that is not in yet. */
export type StatusTone = 'positive' | 'negative' | 'warning' | 'info' | 'neutral' | 'accent' | 'expected';

const TONE_ICON: Record<StatusTone, ReactNode> = {
  positive: <CircleCheck aria-hidden="true" />,
  negative: <CircleX aria-hidden="true" />,
  warning: <TriangleExclamationPoint aria-hidden="true" />,
  info: <Info aria-hidden="true" />,
  neutral: <CircleDashed aria-hidden="true" />,
  accent: <Sparkles aria-hidden="true" />,
  expected: <Clock aria-hidden="true" />,
};

export interface StatusChipProps {
  tone: StatusTone;
  /** The word. Always required: status is never colour alone. */
  label: string;
  icon?: ReactNode;
  size?: 'sm' | 'md';
  className?: string;
  title?: string;
  /** Draw the check icon once (stroke draw-in over 300 ms) when this chip mounts. Reduced: no draw. */
  drawIcon?: boolean;
}

/**
 * Icon + word status label. Tone colours are a second signal, never the only one. A tone change
 * cross-fades colour and fill over --dur-fast; it never pulses.
 */
export function StatusChip({ tone, label, icon, size = 'md', className, title, drawIcon = false }: StatusChipProps) {
  return (
    <span
      className={['status-chip', `status-chip--${tone}`, `status-chip--${size}`, drawIcon ? 'status-chip--draw' : '', className ?? '']
        .filter(Boolean)
        .join(' ')}
      title={title}
    >
      <span className="status-chip__icon">{icon ?? TONE_ICON[tone]}</span>
      <span className="status-chip__label">{label}</span>
    </span>
  );
}
