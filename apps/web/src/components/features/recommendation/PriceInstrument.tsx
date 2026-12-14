/**
 * The price instrument on a pick card: the two chances printed with their keys, the shared PriceScale
 * ruler under them (our estimate and the bookmaker's implied chance on one 0 to 100 tick scale, with
 * the gap in plain words) and the expected return. Our estimate is the amber marker plus fill; the
 * bookmaker's chance is the neutral marker. The printed figures are static from the first frame; the
 * scale draws in once on first view (ticks first, then the markers fade in place).
 */
import type { Recommendation } from '../../../api/types';
import { formatPercent, formatProbabilityPlain } from '../../../lib/format';
import { InfoTip } from '../../ui/InfoTip';
import { PriceScale } from '../common/PriceScale';

export interface PriceInstrumentProps {
  rec: Pick<Recommendation, 'id' | 'estimatedProbability' | 'impliedProbability' | 'expectedValue' | 'proposedStake'>;
  className?: string;
}

export function PriceInstrument({ rec, className }: PriceInstrumentProps) {
  const ours = formatProbabilityPlain(rec.estimatedProbability);
  const theirs = formatProbabilityPlain(rec.impliedProbability);

  return (
    <div className={['price-instrument', className ?? ''].join(' ')}>
      <dl className="price-instrument__legend">
        <div className="price-instrument__row price-instrument__row--ours">
          <dt>
            <span className="price-instrument__key price-instrument__key--ours" aria-hidden="true" />
            Chance it wins (our estimate)
            <InfoTip term="estimatedProbability" />
          </dt>
          <dd className="tabular">{ours}</dd>
        </div>
        <div className="price-instrument__row">
          <dt>
            <span className="price-instrument__key price-instrument__key--plain" aria-hidden="true" />
            Bookmaker&apos;s price implies
            <InfoTip term="impliedProbability" />
          </dt>
          <dd className="tabular">{theirs}</dd>
        </div>
      </dl>
      {/* The shared ruler (features/common/PriceScale): amber marker and fill for ours, neutral for the price, gap in words. */}
      <PriceScale
        ourChance={rec.estimatedProbability}
        impliedChance={rec.impliedProbability}
        drawId={`price-${rec.id}`}
        className="price-instrument__ruler"
      />
      <p className="price-instrument__ev">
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
