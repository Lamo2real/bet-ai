import type { ReactNode } from 'react';
import './features.css';

export interface MeterProps {
  /** Visible label above the bar: "Chance it wins (our estimate)". */
  label: ReactNode;
  /** Value shown at the right of the label, already formatted. */
  valueText: string;
  /** 0 to 100, how full the bar is. */
  percent: number;
  /** accent = ours / the thing that matters, plain = comparison, score = factor bars. */
  tone?: 'accent' | 'plain' | 'score';
  /** Extra element after the label (InfoTip). */
  extra?: ReactNode;
  /** One short line under the bar. */
  note?: ReactNode;
  /** Spoken name, when the visible label is not plain text. */
  ariaLabel?: string;
  size?: 'md' | 'sm';
  className?: string;
}

/**
 * Labelled horizontal bar. The number is always written out next to the
 * label, so the bar is a second signal, never the only one.
 */
export function Meter({ label, valueText, percent, tone = 'accent', extra, note, ariaLabel, size = 'md', className }: MeterProps) {
  const pct = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  return (
    <div className={['f-meter', `f-meter--${tone}`, `f-meter--${size}`, className ?? ''].join(' ')}>
      <div className="f-meter__head">
        <span className="f-meter__label">
          {label}
          {extra}
        </span>
        <span className="f-meter__value tabular">{valueText}</span>
      </div>
      <div
        className="f-meter__track"
        role="meter"
        aria-label={ariaLabel ?? (typeof label === 'string' ? label : undefined)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        aria-valuetext={valueText}
      >
        <span className="f-meter__fill" style={{ inlineSize: `${pct}%` }} />
      </div>
      {note ? <p className="f-meter__note">{note}</p> : null}
    </div>
  );
}
