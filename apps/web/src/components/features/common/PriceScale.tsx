import Decimal from 'decimal.js';
import { TickScale } from '../../ui/TickScale';
import { formatPercent } from '../../../lib/format';

export interface PriceScaleProps {
  /** Our estimate of the chance, a decimal string fraction ("0.54"). */
  ourChance: string | null | undefined;
  /** The chance the price implies (1 / odds), a decimal string fraction ("0.52"). */
  impliedChance: string | null | undefined;
  /** Stable id so the draw-in plays once per pick per session. */
  drawId?: string;
  className?: string;
}

function parse(v: string | null | undefined): Decimal | null {
  if (v == null) return null;
  try {
    const d = new Decimal(v);
    return d.isFinite() && !d.isNegative() && d.lessThanOrEqualTo(1) ? d : null;
  } catch {
    return null;
  }
}

/**
 * The gap between our estimate and the price, in plain words, from decimal strings.
 * "2 points above the price", "1.5 points below the price", "Same as the price". Decimal.js only.
 */
export function priceGapLabel(ourChance: string | null | undefined, impliedChance: string | null | undefined): string | null {
  const ours = parse(ourChance);
  const implied = parse(impliedChance);
  if (!ours || !implied) return null;
  const points = ours.minus(implied).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP);
  if (points.isZero()) return 'Same as the price';
  const abs = points.abs();
  const text = abs.isInteger() ? abs.toFixed(0) : abs.toFixed(1);
  const unit = abs.equals(1) ? 'point' : 'points';
  return `${text} ${unit} ${points.isPositive() ? 'above' : 'below'} the price`;
}

/** 0 to 100 for drawing only (never for maths that matters). */
function toPosition(d: Decimal | null): number {
  return d ? d.times(100).toNumber() : 0;
}

/**
 * Our estimate (amber marker and fill) and the bookmaker's implied chance (neutral marker) on one
 * tick scale, with the gap written in plain words. Shared by the picks and money areas.
 */
export function PriceScale({ ourChance, impliedChance, drawId, className }: PriceScaleProps) {
  const ours = parse(ourChance);
  const implied = parse(impliedChance);
  if (!ours && !implied) return null;
  const gap = priceGapLabel(ourChance, impliedChance);
  const markers = [
    ...(implied ? [{ id: 'implied', value: toPosition(implied), tone: 'plain' as const, label: `The price says ${formatPercent(impliedChance, { dp: 0 })}` }] : []),
    ...(ours ? [{ id: 'ours', value: toPosition(ours), tone: 'accent' as const, label: `Our estimate ${formatPercent(ourChance, { dp: 0 })}` }] : []),
  ];
  return (
    <TickScale
      className={['price-scale', className ?? ''].join(' ')}
      label="Chance it wins, from 0 to 100 percent"
      markers={markers}
      value={ours ? toPosition(ours) : undefined}
      fillTone="accent"
      gapLabel={gap ?? undefined}
      drawId={drawId}
    />
  );
}
