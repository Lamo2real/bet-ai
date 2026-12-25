/**
 * Calibration chart: what we predicted vs what really happened, per bucket.
 * Single series (no legend box: the title names it), a neutral dashed "perfect"
 * guide on the diagonal, our series in amber (2 px line, 10 px dots with a
 * 2 px surface ring), device-pixel hairline gridlines, a hover and focus
 * tooltip per dot, and a table view for screen readers and anyone who prefers
 * numbers. It draws in once, the first time it is in view (the series fades on,
 * dots grow from their centre, 40 ms apart, capped at 200 ms). Transform and
 * opacity only. Under reduced motion it is static.
 */
import { useId, useRef, useState, type CSSProperties } from 'react';
import type { CalibrationBucket } from '../../../api/types';
import { formatPercent, parseDecimal } from '../../../lib/format';
import { Disclosure } from '../../ui/Disclosure';
import { hasBeenSeen, useInViewOnce } from '../../../lib/motion/useInViewOnce';
import { useMotionPreference } from '../../../lib/motion/preference';
import { TableScroll } from '../common/TableScroll';
import './charts.css';

const W = 520;
const H = 400;
const PAD = { top: 16, right: 20, bottom: 52, left: 56 };
const PW = W - PAD.left - PAD.right;
const PH = H - PAD.top - PAD.bottom;
const TICKS = [0, 0.25, 0.5, 0.75, 1];
/** Hit radius in chart units: 50 units stay at least 24 px across on a 320 px phone (about 0.5 scale). */
const HIT_R = 25;

function frac(v: string | null): number | null {
  const d = v === null ? null : parseDecimal(v);
  return d ? Math.max(0, Math.min(1, d.toNumber())) : null;
}

const x = (v: number) => PAD.left + v * PW;
const y = (v: number) => PAD.top + (1 - v) * PH;

interface Point {
  bucket: CalibrationBucket;
  px: number;
  py: number;
  predicted: number;
  observed: number;
}

const DRAW_ID = 'calibration-chart';

const estimatesText = (n: number) => `${n} ${n === 1 ? 'estimate' : 'estimates'}`;

export function CalibrationChart({ buckets }: { buckets: CalibrationBucket[] }) {
  const titleId = useId();
  const descId = useId();
  const [active, setActive] = useState<number | null>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const motion = useMotionPreference();
  const [seenBefore] = useState(() => hasBeenSeen(DRAW_ID));
  const seen = useInViewOnce(plotRef, { id: DRAW_ID, threshold: 0.4 });
  const draw = motion === 'reduced' || seenBefore ? 'done' : seen ? 'play' : 'pending';

  const points: Point[] = buckets
    .map((b) => ({ b, p: frac(b.predicted), o: frac(b.observed) }))
    .filter((v): v is { b: CalibrationBucket; p: number; o: number } => v.p !== null && v.o !== null && v.b.count > 0)
    .sort((a, b) => a.p - b.p)
    .map(({ b, p, o }) => ({ bucket: b, predicted: p, observed: o, px: x(p), py: y(o) }));

  const empty = points.length === 0;
  const total = buckets.reduce((s, b) => s + b.count, 0);
  const activePoint = active !== null ? points[active] : undefined;

  return (
    <figure className="calib">
      <div className="calib__plot" ref={plotRef} data-draw={draw}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="calib__svg"
          role="img"
          aria-labelledby={`${titleId} ${descId}`}
          onPointerLeave={() => setActive(null)}
        >
          <title id={titleId}>Predicted chance compared with what really happened</title>
          <desc id={descId}>
            {empty
              ? 'No estimates on finished matches yet, so there is nothing to compare.'
              : `Each dot is a group of estimates on finished matches. Across is the chance we predicted, up is how often it really happened. Dots on the diagonal line mean our estimates were right. ${points.length} groups, ${estimatesText(total)} in total.`}
          </desc>

          {/* Grid and axes (hairline, recessive) */}
          {TICKS.map((t) => (
            <g key={`g-${t}`}>
              <line className="calib__grid" x1={x(0)} x2={x(1)} y1={y(t)} y2={y(t)} />
              <line className="calib__grid" x1={x(t)} x2={x(t)} y1={y(0)} y2={y(1)} />
              <text className="calib__tick" x={x(0) - 10} y={y(t)} textAnchor="end" dominantBaseline="middle">
                {Math.round(t * 100)}%
              </text>
              <text className="calib__tick" x={x(t)} y={y(0) + 20} textAnchor="middle">
                {Math.round(t * 100)}%
              </text>
            </g>
          ))}
          <text className="calib__axis-label" x={x(0.5)} y={H - 8} textAnchor="middle">
            Chance we predicted
          </text>
          <text
            className="calib__axis-label"
            transform={`translate(14 ${y(0.5)}) rotate(-90)`}
            textAnchor="middle"
            dominantBaseline="middle"
          >
            How often it really won
          </text>

          {/* Perfect guide */}
          <line className="calib__perfect" x1={x(0)} y1={y(0)} x2={x(1)} y2={y(1)} />
          {/* Key for the guide, in the bottom right corner of the plot (high predicted, low won: the
              emptiest corner), so it never sits on the data near the diagonal. */}
          <line className="calib__perfect" x1={x(1) - 140} x2={x(1) - 116} y1={y(0) - 16} y2={y(0) - 16} aria-hidden="true" />
          <text className="calib__perfect-label" x={x(1) - 8} y={y(0) - 16} textAnchor="end" dominantBaseline="middle">
            Perfect estimates
          </text>

          {!empty ? (
            <>
              <polyline className="calib__line" points={points.map((p) => `${p.px},${p.py}`).join(' ')} />
              {points.map((p, i) => (
                <g
                  key={p.bucket.bucket}
                  className={['calib__point', active === i ? 'is-active' : ''].join(' ')}
                  style={{ '--i': Math.min(i, 5) } as CSSProperties}
                  tabIndex={0}
                  role="img"
                  aria-label={`${p.bucket.bucket}: predicted ${formatPercent(p.predicted, { dp: 0 })}, really won ${formatPercent(p.observed, { dp: 0 })}, ${estimatesText(p.bucket.count)}`}
                  onPointerEnter={() => setActive(i)}
                  onFocus={() => setActive(i)}
                  onBlur={() => setActive(null)}
                >
                  <circle className="calib__hit" cx={p.px} cy={p.py} r={HIT_R} />
                  <circle className="calib__dot" cx={p.px} cy={p.py} r={5} />
                </g>
              ))}
            </>
          ) : (
            <text className="calib__empty" x={x(0.5)} y={y(0.55)} textAnchor="middle">
              No finished matches yet
            </text>
          )}
        </svg>
        {activePoint ? (
          <div
            className="calib__tip"
            role="presentation"
            style={{ left: `${(activePoint.px / W) * 100}%`, top: `${(activePoint.py / H) * 100}%` }}
          >
            <strong>{activePoint.bucket.bucket}</strong>
            <span>Predicted: {formatPercent(activePoint.predicted, { dp: 0 })}</span>
            <span>Really won: {formatPercent(activePoint.observed, { dp: 0 })}</span>
            <span>{estimatesText(activePoint.bucket.count)}</span>
          </div>
        ) : null}
      </div>
      <figcaption className="calib__caption">
        Dots above the line: things happened more often than we said. Below the line: less often. With few estimates the dots jump around,
        so do not read too much into them yet.
      </figcaption>
      <Disclosure summary="Show these numbers as a table">
        <TableScroll label="Calibration by group">
          <table className="f-table">
            <caption className="visually-hidden">Calibration by group</caption>
            <thead>
              <tr>
                <th scope="col">Group</th>
                <th scope="col" className="num">
                  We predicted
                </th>
                <th scope="col" className="num">
                  Really won
                </th>
                <th scope="col" className="num">
                  Estimates
                </th>
              </tr>
            </thead>
            <tbody>
              {buckets.map((b) => (
                <tr key={b.bucket}>
                  <th scope="row">{b.bucket}</th>
                  <td className="num">{formatPercent(b.predicted, { dp: 0 })}</td>
                  <td className="num">{b.observed === null ? 'No estimates' : formatPercent(b.observed, { dp: 0 })}</td>
                  <td className="num">{b.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      </Disclosure>
    </figure>
  );
}
