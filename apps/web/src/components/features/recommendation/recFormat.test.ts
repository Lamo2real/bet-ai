import { describe, expect, it } from 'vitest';
import { returnFor, returnForTerms } from './recFormat';
import { demoRecommendation } from '../testing/fixtures';
import { withNothingPlaced } from './AcceptSheet';

const eur = (amount: string) => ({ amount, currency: 'EUR' });

describe('returnFor', () => {
  it('rounds half to even to the cent, like the backend fmt_money', () => {
    // 5.45 x 2.24 = 12.208: 12.21, the figure on the card and in My bets (never 12.20).
    expect(returnFor(eur('5.45'), '2.24')).toEqual(eur('12.21'));
    // Exact halves go to the even cent.
    expect(returnFor(eur('1.00'), '2.125')).toEqual(eur('2.12'));
    expect(returnFor(eur('1.00'), '2.135')).toEqual(eur('2.14'));
    expect(returnFor(eur('10.00'), '1.50')).toEqual(eur('15.00'));
  });

  it('returns zero for input that is not a number', () => {
    expect(returnFor(eur('5.00'), 'abc')).toEqual(eur('0.00'));
  });
});

describe('returnForTerms', () => {
  const rec = demoRecommendation({
    proposedStake: eur('5.45'),
    quote: { ...demoRecommendation().quote, odds: '2.24' },
    potentialReturn: eur('12.21'),
  });

  it('uses the API figure when the terms are the ones it priced (compared as decimals)', () => {
    expect(returnForTerms(rec, eur('5.45'), '2.24')).toBe(rec.potentialReturn);
    expect(returnForTerms(rec, eur('5.450'), '2.240')).toBe(rec.potentialReturn);
  });

  it('works the figure out for other terms', () => {
    // 11.445 is an exact half: it goes to the even cent.
    expect(returnForTerms(rec, eur('5.45'), '2.10')).toEqual(eur('11.44'));
    expect(returnForTerms(rec, eur('4.00'), '2.24')).toEqual(eur('8.96'));
  });
});

describe('withNothingPlaced', () => {
  it('says "Nothing was placed." exactly once', () => {
    const api = 'The odds dropped from 3.10 to 2.40. That is more than your allowed 3% drop, so please check again. Nothing was placed.';
    expect(withNothingPlaced(api)).toBe(api);
    expect(withNothingPlaced('The odds dropped.')).toBe('The odds dropped. Nothing was placed.');
  });
});
