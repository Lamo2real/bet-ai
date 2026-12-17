import { useRef, useState, type CSSProperties } from 'react';
import { hasBeenSeen, useInViewOnce } from '../../lib/motion/useInViewOnce';
import { useMotionPreference } from '../../lib/motion/preference';

export interface TickMarker {
  id: string;
  /** Position. Linear: 0 to 100 (a display ratio, drawing only). Log: the raw count (1 to max). */
  value: number;
  /** accent = our estimate (amber), plain = the comparison (the bookmaker's implied chance). */
  tone: 'accent' | 'plain';
  /** Words for screen readers and the legend: "Our estimate 54%". */
  label: string;
  /**
   * Optional visible caption pinned above the marker ("You are here: 3 finished bets"). It slides from
   * left aligned at 0 to right aligned at 100, so it never leaves the ruler. aria-hidden: the label
   * is already spoken.
   */
  caption?: string;
}

export interface TickScaleProps {
  /** Spoken summary, in words. The markers' labels and the gap label are added to it. */
  label: string;
  markers?: TickMarker[];
  /** Fill up to this position (same unit as marker values). Omit for no fill. */
  value?: number;
  fillTone?: 'accent' | 'plain' | 'neutral';
  scale?: 'linear' | 'log';
  /** Log scale only: the top of the scale (7700 on Results). */
  max?: number;
  /** Log scale only: labelled ticks, e.g. [1, 10, 100, 1000, 7700]. */
  ticks?: number[];
  /** Linear only: a major tick every this many percent (default 10). */
  majorEvery?: number;
  /** The gap in plain words, shown under the scale: "Our chance is 2 points higher". */
  gapLabel?: string;
  /** Stable id so the draw-in plays once per element per session. */
  drawId?: string;
  /** A target tick at this position (same unit as marker values): a full-height neutral hairline. */
  target?: number;
  /** Always show a 4 px stub of the fill at the start, so a count near zero still reads as "started". */
  minStub?: boolean;
  className?: string;
}

/** Position on the scale, 0 to 100. Log: log10(v) / log10(max). Drawing only, never money maths. */
export function scalePosition(value: number, scale: 'linear' | 'log', max = 100): number {
  if (!Number.isFinite(value)) return 0;
  if (scale === 'log') {
    if (value <= 1 || max <= 1) return 0;
    return Math.max(0, Math.min(100, (Math.log10(value) / Math.log10(max)) * 100));
  }
  return Math.max(0, Math.min(100, value));
}

function tickLabel(n: number): string {
  return n.toLocaleString('en-GB');
}

/**
 * The signature tick scale (design system 8.1): a 0 to 100 hairline ruler with a minor tick every
 * 4 px and a major tick every 10 percent. Our estimate is a 2 px amber marker plus fill; the
 * comparison is a neutral marker on the same scale. role="img" with the whole reading in words.
 * It draws in once on first view: ticks grow from the start, then the markers fade in place.
 */
export function TickScale({
  label,
  markers = [],
  value,
  fillTone = 'accent',
  scale = 'linear',
  max = 100,
  ticks,
  majorEvery = 10,
  gapLabel,
  drawId,
  target,
  minStub = false,
  className,
}: TickScaleProps) {
  const ref = useRef<HTMLDivElement>(null);
  const motion = useMotionPreference();
  const [seenBefore] = useState(() => (drawId ? hasBeenSeen(drawId) : false));
  const seen = useInViewOnce(ref, { id: drawId });
  // "pending" until first view, then "play" (CSS runs the draw-in once and holds). "done" when this
  // element already drew in this session, and always under reduced motion.
  const draw = motion === 'reduced' || seenBefore ? 'done' : seen ? 'play' : 'pending';

  const spoken = [label, ...markers.map((m) => m.label), gapLabel].filter(Boolean).join('. ');
  const majors =
    scale === 'log'
      ? (ticks ?? []).map((t) => ({ at: scalePosition(t, 'log', max), text: tickLabel(t) }))
      : Array.from({ length: Math.floor(100 / majorEvery) + 1 }, (_, i) => ({ at: i * majorEvery, text: '' }));
  const fill = value === undefined ? null : scalePosition(value, scale, max) / 100;

  const captioned = markers.filter((m) => m.caption);

  return (
    <div ref={ref} className={['tick-scale', `tick-scale--${scale}`, className ?? ''].join(' ')} data-draw={draw}>
      {captioned.length > 0 ? (
        <div className="tick-scale__captions" aria-hidden="true">
          {captioned.map((m) => (
            <span
              key={m.id}
              className={`tick-scale__caption tick-scale__caption--${m.tone}`}
              style={{ '--at': scalePosition(m.value, scale, max) } as CSSProperties}
            >
              {m.caption}
            </span>
          ))}
        </div>
      ) : null}
      <div className="tick-scale__ruler" role="img" aria-label={spoken}>
        <span className="tick-scale__ticks" aria-hidden="true">
          {majors.map((m) => (
            <span key={`${m.at}`} className="tick-scale__major" style={{ '--at': m.at } as CSSProperties} />
          ))}
        </span>
        {target !== undefined ? (
          <span className="tick-scale__target" aria-hidden="true" style={{ '--at': scalePosition(target, scale, max) } as CSSProperties} />
        ) : null}
        {fill !== null && minStub ? <span className={`tick-scale__stub tick-scale__fill--${fillTone}`} aria-hidden="true" /> : null}
        {fill !== null ? (
          <span className={`tick-scale__fill tick-scale__fill--${fillTone}`} aria-hidden="true" style={{ '--p': fill } as CSSProperties} />
        ) : null}
        {markers.map((m) => (
          <span
            key={m.id}
            className={`tick-scale__marker tick-scale__marker--${m.tone}`}
            aria-hidden="true"
            style={{ '--at': scalePosition(m.value, scale, max) } as CSSProperties}
          />
        ))}
      </div>
      {scale === 'log' && majors.some((m) => m.text) ? (
        <div className="tick-scale__labels" aria-hidden="true">
          {majors.map((m) => (
            <span key={m.text} className="tick-scale__label figure" style={{ '--at': m.at } as CSSProperties}>
              {m.text}
            </span>
          ))}
        </div>
      ) : null}
      {gapLabel ? (
        <p className="tick-scale__gap" aria-hidden="true">
          {gapLabel}
        </p>
      ) : null}
    </div>
  );
}
