/**
 * Poisson helpers, computed with decimal.js so probabilities never pass
 * through floats.
 */
import { D, type Dec, type DecimalInput, dec } from '../decimal.js';

/** P(X = k) for a Poisson with mean lambda. */
export function poissonPmf(lambda: DecimalInput, k: number): Dec {
  const l = dec(lambda, 'rate');
  if (l.lt(0)) throw new RangeError('A Poisson rate cannot be negative.');
  if (!Number.isInteger(k) || k < 0) return new D(0);
  let term = D.exp(l.neg());
  for (let i = 1; i <= k; i++) term = term.mul(l).div(i);
  return term;
}

/** P(X >= k) for a Poisson with mean lambda. */
export function poissonAtLeast(lambda: DecimalInput, k: number): Dec {
  if (k <= 0) return new D(1);
  let below = new D(0);
  for (let i = 0; i < k; i++) below = below.plus(poissonPmf(lambda, i));
  const p = new D(1).minus(below);
  return p.lt(0) ? new D(0) : p;
}

/** Smallest count that wins an OVER bet on this line: floor(line) + 1. "0.5" gives 1, "1.5" gives 2. */
export function overLineThreshold(line: DecimalInput): number {
  return dec(line, 'line').floor().toNumber() + 1;
}
