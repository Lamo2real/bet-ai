/**
 * The price instrument: our estimate and the bookmaker's implied chance on one 0 to 100 tick scale,
 * with the gap between them in plain words. Our estimate is the amber marker plus fill; the
 * bookmaker's chance is the neutral marker. The printed figures are static from the first frame; the
 * scale draws in once on first view (ticks first, then the markers fade in place).
 */
import Decimal from 'decimal.js';
import type { Recommendation } from '../../../api/types';
import { formatPercent, formatProbabilityPlain } from '../../../lib/format';
import { InfoTip } from '../../ui/InfoTip';
import { TickScale } from '../../ui/TickScale';
import { probabilityPercent } from './recFormat';

/**
 * The gap between our estimate and the price, in whole percentage points and plain words:
 * "2 points above the price", "1 point below the price", "Level with the price". Decimal maths only.
 * Returns null when either chance is missing or not a number.
 */
export function priceGapWords(estimate: string | null | undefined, implied: string | null | undefined): string | null {
  if (!estimate || !implied) return null;
  let points: Decimal;
  try {
    points = new Decimal(estimate).minus(implied).times(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  } catch {
    return null;
  }
  if (points.isZero()) return 'Level with the price';
  const size = points.abs().toFixed(0);
  const unit = size === '1' ? 'point' : 'points';
  return `${size} ${unit} ${points.isPositive() ? 'above' : 'below'} the price`;
}

export interface PriceScaleProps {
  rec: Pick<Recommendation, 'id' | 'estimatedProbability' | 'impliedProbability' | 'expectedValue' | 'proposedStake'>;
  className?: string;
}

export function PriceScale({ rec, className }: PriceScaleProps) {
  const ours = formatProbabilityPlain(rec.estimatedProbability);
  const theirs = formatProbabilityPlain(rec.impliedProbability);
  const gap = priceGapWords(rec.estimatedProbability, rec.impliedProbability);
  const estimate = probabilityPercent(rec.estimatedProbability);
  const implied = probabilityPercent(rec.impliedProbability);

  return (
    <div className={['price-scale', className ?? ''].join(' ')}>
      <dl className="price-scale__legend">
        <div className="price-scale__row price-scale__row--ours">
          <dt>
            <span className="price-scale__key price-scale__key--ours" aria-hidden="true" />
            Chance it wins (our estimate)
            <InfoTip term="estimatedProbability" />
          </dt>
          <dd className="tabular">{ours}</dd>
        </div>
        <div className="price-scale__row">
          <dt>
            <span className="price-scale__key price-scale__key--plain" aria-hidden="true" />
            Bookmaker&apos;s price implies
            <InfoTip term="impliedProbability" />
          </dt>
          <dd className="tabular">{theirs}</dd>
        </div>
      </dl>
      <TickScale
        label="Chance it wins, our estimate against the bookmaker's price, on a scale from 0 to 100 percent"
        markers={[
          { id: 'ours', value: estimate, tone: 'accent', label: `Our estimate ${ours}` },
          { id: 'implied', value: implied, tone: 'plain', label: `Bookmaker's price implies ${theirs}` },
        ]}
        value={estimate}
        fillTone="accent"
        gapLabel={gap ?? undefined}
        drawId={`price-${rec.id}`}
        className="price-scale__ruler"
      />
      <p className="price-scale__ev">
        <span>
          Expected return:{' '}
          <strong className="tabular">
            {formatPercent(rec.expectedValue, { dp: 0, signed: true })} per 1 {rec.proposedStake.currency}
          </strong>{' '}
          (estimate)
        </span>
        <InfoTip term="expectedValue" align="end" />
      </p>
    </div>
  );
}
