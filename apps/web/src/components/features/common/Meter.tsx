import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { hasBeenSeen, useInViewOnce } from '../../../lib/motion/useInViewOnce';
import { useMotionPreference } from '../../../lib/motion/preference';
import './features.css';

export interface MeterProps {
  /** Visible label above the bar: "Chance it wins (our estimate)". */
  label: ReactNode;
  /** Value shown at the right of the label, already formatted. */
  valueText: string;
  /** 0 to 100, how full the bar is (drawing only). */
  percent: number;
  /**
   * accent = our estimate (the amber marker's colour), plain = a comparison, neutral = everything else
   * (factor and confidence bars). score is the old name of neutral.
   */
  tone?: 'accent' | 'plain' | 'neutral' | 'score';
  /** Extra element after the label (InfoTip). */
  extra?: ReactNode;
  /** One short line under the bar. */
  note?: ReactNode;
  /** Spoken name, when the visible label is not plain text. */
  ariaLabel?: string;
  size?: 'md' | 'sm';
  /** Stable id: the bar draws in once per session for this id. */
  drawId?: string;
  /** Position among the meters of one card (0 based): draw-ins are 40 ms apart. */
  index?: number;
  className?: string;
}

/**
 * Labelled horizontal bar. The number is always written out next to the label (static from the first
 * frame), so the bar is a second signal, never the only one. The fill is full width and scaled
 * (transform only); it draws in once on first view and later moves only when the value changes.
 */
export function Meter({
  label,
  valueText,
  percent,
  tone = 'accent',
  extra,
  note,
  ariaLabel,
  size = 'md',
  drawId,
  index = 0,
  className,
}: MeterProps) {
  const pct = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  const resolvedTone = tone === 'score' ? 'neutral' : tone;
  const ref = useRef<HTMLDivElement>(null);
  const motion = useMotionPreference();
  const [seenBefore] = useState(() => (drawId ? hasBeenSeen(drawId) : false));
  const seen = useInViewOnce(ref, { id: drawId });
  const draw = motion === 'reduced' || seenBefore ? 'done' : seen ? 'play' : 'pending';
  return (
    <div
      className={['f-meter', `f-meter--${resolvedTone}`, `f-meter--${size}`, className ?? ''].join(' ')}
      data-draw={draw}
      style={{ '--meter-i': Math.min(Math.max(0, index), 5) } as CSSProperties}
    >
      <div className="f-meter__head">
        <span className="f-meter__label">
          {label}
          {extra}
        </span>
        <span className="f-meter__value tabular">{valueText}</span>
      </div>
      <div
        ref={ref}
        className="f-meter__track"
        role="meter"
        aria-label={ariaLabel ?? (typeof label === 'string' ? label : undefined)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        aria-valuetext={valueText}
      >
        <span className="f-meter__fill" style={{ '--p': pct / 100 } as CSSProperties} />
      </div>
      {note ? <p className="f-meter__note">{note}</p> : null}
    </div>
  );
}
