/**
 * Model and betting performance metrics. Decimal strings out, 4 dp.
 *
 * - Brier score: mean of (p - outcome)^2. Lower is better. 0.25 = coin-flip guessing at 50%.
 * - Log loss: mean of -[y ln p + (1 - y) ln(1 - p)], p clipped to [1e-15, 1 - 1e-15].
 * - Calibration buckets: group predictions by probability and compare the average
 *   prediction with how often it actually happened.
 * - ROI: profit / money put in. Yield: profit / total staked over a list of settled bets.
 * - Closing line value: takenOdds / closingOdds - 1. Positive = we beat the final price.
 * - Wilson interval: a fair range for a win rate given the sample size.
 */
import { D, type Dec, type DecimalInput, dec, fmt4, oddsDec, probDec } from './decimal.js';

export type Outcome = 0 | 1 | boolean;
const y = (o: Outcome): number => (o === true || o === 1 ? 1 : 0);

function checkLengths(predictions: readonly unknown[], outcomes: readonly unknown[]): void {
  if (predictions.length !== outcomes.length) throw new RangeError('Predictions and outcomes must have the same length.');
  if (predictions.length === 0) throw new RangeError('At least one prediction is needed.');
}

export function brierScore(predictions: readonly DecimalInput[], outcomes: readonly Outcome[]): string {
  checkLengths(predictions, outcomes);
  const total = predictions.reduce<Dec>((acc, p, i) => acc.plus(probDec(p).minus(y(outcomes[i]!)).pow(2)), new D(0));
  return fmt4(total.div(predictions.length));
}

export const LOG_LOSS_EPSILON = '1e-15';

export function logLoss(predictions: readonly DecimalInput[], outcomes: readonly Outcome[]): string {
  checkLengths(predictions, outcomes);
  const eps = new D(LOG_LOSS_EPSILON);
  const hi = new D(1).minus(eps);
  const total = predictions.reduce<Dec>((acc, raw, i) => {
    let p = probDec(raw);
    if (p.lt(eps)) p = eps;
    if (p.gt(hi)) p = hi;
    const term = y(outcomes[i]!) === 1 ? p.ln() : new D(1).minus(p).ln();
    return acc.minus(term);
  }, new D(0));
  return fmt4(total.div(predictions.length));
}

export interface CalibrationBucket {
  bin: number;
  lower: string;
  upper: string;
  count: number;
  /** Average predicted probability in the bucket, null if empty. */
  meanPredicted: string | null;
  /** Share of outcomes that happened, null if empty. */
  observedFrequency: string | null;
}

export function calibrationBuckets(
  predictions: readonly DecimalInput[],
  outcomes: readonly Outcome[],
  bins = 10,
): CalibrationBucket[] {
  if (!Number.isInteger(bins) || bins < 1) throw new RangeError('The number of buckets must be a whole number of at least 1.');
  if (predictions.length !== outcomes.length) throw new RangeError('Predictions and outcomes must have the same length.');
  const acc = Array.from({ length: bins }, () => ({ n: 0, sumP: new D(0), hits: 0 }));
  predictions.forEach((raw, i) => {
    const p = probDec(raw);
    // p = 1 goes into the last bucket.
    const idx = Math.min(bins - 1, p.mul(bins).floor().toNumber());
    const b = acc[idx]!;
    b.n += 1;
    b.sumP = b.sumP.plus(p);
    b.hits += y(outcomes[i]!);
  });
  return acc.map((b, i) => ({
    bin: i,
    lower: fmt4(new D(i).div(bins)),
    upper: fmt4(new D(i + 1).div(bins)),
    count: b.n,
    meanPredicted: b.n ? fmt4(b.sumP.div(b.n)) : null,
    observedFrequency: b.n ? fmt4(new D(b.hits).div(b.n)) : null,
  }));
}

/** Return on investment: profit / invested. null when nothing was invested. */
export function roi(profit: DecimalInput, invested: DecimalInput): string | null {
  const inv = dec(invested, 'invested');
  if (inv.lte(0)) return null;
  return fmt4(dec(profit, 'profit').div(inv));
}

/** Yield over settled bets: sum(payout - stake) / sum(stake). null when nothing was staked. */
export function betYield(bets: readonly { stake: DecimalInput; payout: DecimalInput }[]): string | null {
  const staked = bets.reduce<Dec>((a, b) => a.plus(dec(b.stake, 'stake')), new D(0));
  if (staked.lte(0)) return null;
  const profit = bets.reduce<Dec>((a, b) => a.plus(dec(b.payout, 'payout')).minus(dec(b.stake, 'stake')), new D(0));
  return fmt4(profit.div(staked));
}
export { betYield as yield };

/** Closing line value: takenOdds / closingOdds - 1. */
export function closingLineValue(takenOdds: DecimalInput, closingOdds: DecimalInput): string {
  return fmt4(oddsDec(takenOdds, 'taken odds').div(oddsDec(closingOdds, 'closing odds')).minus(1));
}

/** Wilson score interval for a win rate (default 95%, z = 1.96). */
export function wilsonInterval(wins: number, n: number, z: DecimalInput = '1.96'): { lower: string; upper: string } {
  if (!Number.isInteger(wins) || !Number.isInteger(n) || wins < 0 || n < 0 || wins > n) {
    throw new RangeError('Wins and total must be whole numbers with 0 <= wins <= total.');
  }
  if (n === 0) return { lower: '0.0000', upper: '1.0000' };
  const zz = dec(z, 'z');
  const z2 = zz.pow(2);
  const nn = new D(n);
  const ph = new D(wins).div(nn);
  const denom = new D(1).plus(z2.div(nn));
  const centre = ph.plus(z2.div(nn.mul(2))).div(denom);
  const half = zz.mul(ph.mul(new D(1).minus(ph)).div(nn).plus(z2.div(nn.pow(2).mul(4))).sqrt()).div(denom);
  const lower = centre.minus(half);
  const upper = centre.plus(half);
  return { lower: fmt4(lower.lt(0) ? new D(0) : lower), upper: fmt4(upper.gt(1) ? new D(1) : upper) };
}
