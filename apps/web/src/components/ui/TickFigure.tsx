import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { decimalDirection, diffDecimalString, type DecimalDirection } from '../../lib/motion/decimalDiff';
import { useMotionPreference } from '../../lib/motion/preference';

export interface TickFigureProps {
  /** The exact display string from the server (or formatted from it): "2.34", "EUR 545.88". */
  value: string;
  /**
   * The plain decimal behind the value, when the display string has words or a currency ("2.34" for
   * "EUR 2.34"). Used only to decide the direction with Decimal.cmp.
   */
  decimal?: string;
  /** Show an arrow and "up" or "down" after a change. */
  showDirection?: boolean;
  /** Politely announce the new value (only the final string is ever read). */
  announce?: boolean;
  /** No animation at all: the accept path freezes figures once they can be read. */
  frozen?: boolean;
  className?: string;
  /** Optional element after the figure (unit, chip). */
  after?: ReactNode;
}

interface Roll {
  key: number;
  prev: string;
  next: string;
  direction: DecimalDirection;
}

/**
 * Display figures (the headline odds, stake and return) tighten the cells of the decimal point, the
 * thousands comma and the space after the currency, so "6.65" does not read as "6 . 65" in a mono font.
 * Opt in with `--punct-tighten` (ch per side); the pinned width subtracts the same amount.
 */
const PUNCT = new Set(['.', ',', ' ']);
const isPunct = (ch: string) => PUNCT.has(ch);
const countPunct = (value: string) => [...value].filter(isPunct).length;

/**
 * A static figure with the same tightened punctuation as TickFigure, for display sizes. Screen readers
 * (and text queries) get the whole string in one piece; the split copy is aria-hidden.
 */
export function FigureText({ value }: { value: string }) {
  return (
    <>
      <span className="visually-hidden">{value}</span>
      <span aria-hidden="true">
        {[...value].map((ch, i) => (isPunct(ch) ? <span key={i} className="figure__punct">{ch}</span> : ch))}
      </span>
    </>
  );
}

/**
 * A figure that changes by rolling only its changed characters: the old character leaves 4 px up and
 * fades, the new one arrives from 4 px below, over --dur-base. It never counts through intermediate
 * values and always lands on `value` exactly. Screen readers get one visually hidden span with the
 * final string; the moving copy and the direction cue are aria-hidden. Width is pinned in ch so
 * nothing around it shifts. Direction comes from Decimal.cmp, never from JS numbers.
 */
export function TickFigure({ value, decimal, showDirection = false, announce = false, frozen = false, className, after }: TickFigureProps) {
  const motion = useMotionPreference();
  const still = frozen || motion === 'reduced';
  const prevValue = useRef(value);
  const prevDecimal = useRef(decimal ?? value);
  const counter = useRef(0);
  const [roll, setRoll] = useState<Roll | null>(null);

  useEffect(() => {
    const before = prevValue.current;
    const beforeDecimal = prevDecimal.current;
    prevValue.current = value;
    prevDecimal.current = decimal ?? value;
    if (before === value) return;
    counter.current += 1;
    setRoll({ key: counter.current, prev: before, next: value, direction: decimalDirection(beforeDecimal, decimal ?? value) });
  }, [value, decimal]);

  const active = roll && roll.next === value ? roll : null;
  const chars = diffDecimalString(active && !still ? active.prev : null, value);
  const direction = active?.direction ?? 'same';

  return (
    <span className={['tick-figure', 'figure', className ?? ''].join(' ')} data-frozen={still ? '' : undefined}>
      <span className="visually-hidden" aria-live={announce ? 'polite' : undefined} aria-atomic={announce ? true : undefined}>
        {value}
      </span>
      <span
        className="tick-figure__roll"
        aria-hidden="true"
        style={{ '--chars': value.length, '--puncts': countPunct(value) } as CSSProperties}
        key={active?.key ?? 0}
      >
        {chars.map((c, i) => (
          <span key={i} className={['tick-figure__char', c.changed ? 'is-changed' : '', isPunct(c.char) ? 'is-punct' : ''].join(' ')}>
            {c.changed && c.prev !== undefined ? <span className="tick-figure__old">{c.prev}</span> : null}
            <span className="tick-figure__new">{c.char}</span>
          </span>
        ))}
      </span>
      {showDirection && direction !== 'same' ? (
        <span className={`tick-figure__dir tick-figure__dir--${direction}`} aria-hidden="true">
          {direction === 'up' ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />}
          <span>{direction}</span>
        </span>
      ) : null}
      {after}
    </span>
  );
}
