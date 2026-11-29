/**
 * Decimal helpers shared by every money, odds and probability calculation.
 *
 * Rounding policy (documented once, used everywhere):
 * - Internal precision is 40 significant digits, so intermediate results never
 *   lose cents or basis points.
 * - Probabilities, expected value and ratios are rounded to 4 decimal places
 *   with ROUND_HALF_EVEN ("banker's rounding": a tie such as 0.12345 goes to the
 *   even neighbour 0.1234). Half-even has no upward bias when many values are
 *   summed, which keeps reports honest.
 * - Money shown to the user (potential return, payouts, P&L) is rounded to
 *   2 decimal places with ROUND_HALF_EVEN.
 * - Stakes are the exception: they are rounded DOWN to 2 decimal places so a
 *   computed stake can never exceed a limit or the available balance.
 *
 * Never use JavaScript floats for money. Convert with `dec()` and format with
 * `fmt4()` / `fmtMoney()`.
 */
import DecimalModule from 'decimal.js';

type DecimalCtor = typeof DecimalModule.Decimal;

// decimal.js ships a default-only ESM build (the class itself) and a CommonJS
// build that also exposes `.Decimal`. This picks the class in both cases.
const Base = ((DecimalModule as unknown as { Decimal?: DecimalCtor }).Decimal ??
  (DecimalModule as unknown as DecimalCtor)) as DecimalCtor;

/** Project-wide Decimal constructor: precision 40, banker's rounding. */
export const D = Base.clone({ precision: 40, rounding: Base.ROUND_HALF_EVEN });
export type Dec = InstanceType<typeof D>;
export type DecimalInput = string | number | Dec;

export const ROUND_HALF_EVEN = Base.ROUND_HALF_EVEN;
export const ROUND_DOWN = Base.ROUND_DOWN;

/** Parse a decimal string (or number for non-money inputs). Throws on junk. */
export function dec(value: DecimalInput, label = 'value'): Dec {
  let d: Dec;
  try {
    d = new D(value);
  } catch {
    throw new RangeError(`The ${label} "${String(value)}" is not a number.`);
  }
  if (!d.isFinite()) throw new RangeError(`The ${label} "${String(value)}" is not a finite number.`);
  return d;
}

/** 4 decimal places, banker's rounding. Used for probabilities, EV, ratios. */
export function fmt4(value: Dec): string {
  return fixZero(value.toDecimalPlaces(4, ROUND_HALF_EVEN).toFixed(4));
}

/** 2 decimal places, banker's rounding. Used for money shown to the user. */
export function fmtMoney(value: Dec): string {
  return fixZero(value.toDecimalPlaces(2, ROUND_HALF_EVEN).toFixed(2));
}

/** 2 decimal places, always rounded down. Used for stakes. */
export function fmtStake(value: Dec): string {
  return fixZero(value.toDecimalPlaces(2, ROUND_DOWN).toFixed(2));
}

/** Avoid "-0.0000" style output. */
function fixZero(s: string): string {
  return /^-0(\.0+)?$/.test(s) ? s.slice(1) : s;
}

/** Validate decimal odds (> 1) and return them as a Decimal. */
export function oddsDec(odds: DecimalInput, label = 'odds'): Dec {
  const o = dec(odds, label);
  if (o.lte(1)) throw new RangeError(`The ${label} must be greater than 1.00 (got "${String(odds)}").`);
  return o;
}

/** Validate a probability in [0, 1] and return it as a Decimal. */
export function probDec(p: DecimalInput, label = 'probability'): Dec {
  const d = dec(p, label);
  if (d.lt(0) || d.gt(1)) throw new RangeError(`The ${label} must be between 0 and 1 (got "${String(p)}").`);
  return d;
}

export function minDec(a: Dec, b: Dec): Dec {
  return a.lte(b) ? a : b;
}

export function maxDec(a: Dec, b: Dec): Dec {
  return a.gte(b) ? a : b;
}
