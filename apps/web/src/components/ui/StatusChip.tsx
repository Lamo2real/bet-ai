import type { ReactNode } from 'react';
import {
  CircleCheck,
  CircleDashed,
  CircleX,
  Info,
  Sparkles,
  TriangleExclamationPoint,
} from 'lucide-react';

export type StatusTone = 'positive' | 'negative' | 'warning' | 'info' | 'neutral' | 'accent';

const TONE_ICON: Record<StatusTone, ReactNode> = {
  positive: <CircleCheck aria-hidden="true" />,
  negative: <CircleX aria-hidden="true" />,
  warning: <TriangleExclamationPoint aria-hidden="true" />,
  info: <Info aria-hidden="true" />,
  neutral: <CircleDashed aria-hidden="true" />,
  accent: <Sparkles aria-hidden="true" />,
};

export interface StatusChipProps {
  tone: StatusTone;
  /** The word. Always required: status is never colour alone. */
  label: string;
  icon?: ReactNode;
  size?: 'sm' | 'md';
  className?: string;
  title?: string;
}

/** Icon + word status label. Tone colours are a second signal, never the only one. */
export function StatusChip({ tone, label, icon, size = 'md', className, title }: StatusChipProps) {
  return (
    <span className={['status-chip', `status-chip--${tone}`, `status-chip--${size}`, className ?? ''].join(' ')} title={title}>
      <span className="status-chip__icon">{icon ?? TONE_ICON[tone]}</span>
      <span className="status-chip__label">{label}</span>
    </span>
  );
}
