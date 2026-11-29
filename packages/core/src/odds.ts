/**
 * Odds and value math. Pure functions, decimal strings in and out.
 *
 * Probabilities and expected value come back with 4 decimal places, money with
 * 2 decimal places. Rounding is banker's rounding, see `decimal.ts`.
 */
import { D, type DecimalInput, dec, fmt4, fmtMoney, oddsDec, probDec } from './decimal.js';
import type { Money } from './schemas.js';

/**
 * Raw implied probability of decimal odds: 1 / O.
 * Example: odds "5.00" give "0.2000" (the bookmaker price says 20 in 100).
 * This still contains the bookmaker's margin.
 */
export function impliedProbability(odds: DecimalInput): string {
  return fmt4(new D(1).div(oddsDec(odds)));
}

/**
 * Expected net return per 1 unit staked: p * O - 1.
 * Example: p "0.28" and odds "5.00" give "0.4000" (+40% per unit, on average,
 * IF the probability estimate is right). It is an estimate, not a promise.
 */
export function expectedValue(probability: DecimalInput, odds: DecimalInput): string {
  return fmt4(probDec(probability).mul(oddsDec(odds)).minus(1));
}

/**
 * Margin-adjusted ("fair") probabilities for a COMPLETE market, where every
 * possible selection is priced (for example YES and NO, or OVER and UNDER on
 * the same line at the same bookmaker): (1 / O_i) / sum(1 / O_j).
 *
 * Only call this when the whole market is available. With a partial market the
 * result would be wrong, so fewer than 2 prices throws.
 */
export function marginAdjustedProbabilities(oddsOfCompleteMarket: readonly DecimalInput[]): string[] {
  if (oddsOfCompleteMarket.length < 2) {
    throw new RangeError('A complete market needs at least 2 prices (for example YES and NO).');
  }
  const inverses = oddsOfCompleteMarket.map((o, i) => new D(1).div(oddsDec(o, `odds #${i + 1}`)));
  const total = inverses.reduce((acc, x) => acc.plus(x), new D(0));
  return inverses.map((x) => fmt4(x.div(total)));
}

/**
 * Bookmaker margin ("overround") of a complete market: sum(1 / O_i) - 1.
 * Example: YES 1.90 and NO 1.90 give "0.0526" (about 5.3% built-in margin).
 */
export function bookmakerMargin(oddsOfCompleteMarket: readonly DecimalInput[]): string {
  if (oddsOfCompleteMarket.length < 2) {
    throw new RangeError('A complete market needs at least 2 prices (for example YES and NO).');
  }
  const total = oddsOfCompleteMarket.reduce<InstanceType<typeof D>>(
    (acc, o, i) => acc.plus(new D(1).div(oddsDec(o, `odds #${i + 1}`))),
    new D(0),
  );
  return fmt4(total.minus(1));
}

/**
 * Total paid back if the bet wins (stake included): stake * O.
 * Example: EUR 5.00 at 5.00 returns EUR 25.00.
 */
export function potentialReturn(stake: Money, odds: DecimalInput): Money {
  const s = dec(stake.amount, 'stake');
  if (s.lt(0)) throw new RangeError('The stake cannot be negative.');
  return { amount: fmtMoney(s.mul(oddsDec(odds))), currency: stake.currency };
}

/**
 * Relative change between two prices: (new - old) / old.
 * Negative means the odds dropped (worse for us), positive means they rose.
 * Example: 5.00 to 4.80 gives "-0.0400" (a 4% drop).
 */
export function relativeOddsChange(oldOdds: DecimalInput, newOdds: DecimalInput): string {
  const o = oddsDec(oldOdds, 'old odds');
  const n = oddsDec(newOdds, 'new odds');
  return fmt4(n.minus(o).div(o));
}

/**
 * Plain-language version of a probability for the UI: "28 in 100".
 * Values that round to 0 but are not 0 say "less than 1 in 100"; values that
 * round to 100 but are not certain say "more than 99 in 100".
 */
export function probabilityToFraction(probability: DecimalInput): string {
  const p = probDec(probability);
  const n = p.mul(100).toDecimalPlaces(0).toNumber();
  if (n === 0 && p.gt(0)) return 'less than 1 in 100';
  if (n === 100 && p.lt(1)) return 'more than 99 in 100';
  return `${n} in 100`;
}
