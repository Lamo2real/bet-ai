import { describe, expect, it } from 'vitest';
import {
  bookmakerMargin,
  expectedValue,
  impliedProbability,
  marginAdjustedProbabilities,
  potentialReturn,
  probabilityToFraction,
  relativeOddsChange,
} from './odds.js';
import { D, fmt4, fmtMoney, fmtStake } from './decimal.js';

describe('odds math', () => {
  it('brief example: p 0.28 at odds 5.00 gives EV 0.4000 and implied 0.2000', () => {
    expect(expectedValue('0.28', '5.00')).toBe('0.4000');
    expect(impliedProbability('5.00')).toBe('0.2000');
  });

  it('EV can be negative and zero', () => {
    expect(expectedValue('0.10', '5.00')).toBe('-0.5000');
    expect(expectedValue('0.20', '5.00')).toBe('0.0000');
  });

  it('implied probability rounds to 4 dp', () => {
    expect(impliedProbability('3.00')).toBe('0.3333');
    expect(impliedProbability('1.90')).toBe('0.5263');
  });

  it('margin normalisation for a two-way market', () => {
    expect(marginAdjustedProbabilities(['1.90', '1.90'])).toEqual(['0.5000', '0.5000']);
    // 1/1.5 = 0.6667, 1/2.5 = 0.4, sum 1.0667, so 0.625 and 0.375
    expect(marginAdjustedProbabilities(['1.50', '2.50'])).toEqual(['0.6250', '0.3750']);
  });

  it('margin-adjusted probabilities sum to about 1 for a three-way market', () => {
    const ps = marginAdjustedProbabilities(['2.10', '3.40', '3.60']).map((p) => new D(p));
    const sum = ps.reduce((x, y) => x.plus(y), new D(0));
    expect(sum.minus(1).abs().lte('0.0002')).toBe(true);
  });

  it('bookmaker margin', () => {
    expect(bookmakerMargin(['1.90', '1.90'])).toBe('0.0526');
    expect(bookmakerMargin(['2.00', '2.00'])).toBe('0.0000');
  });

  it('rejects incomplete markets and bad inputs', () => {
    expect(() => marginAdjustedProbabilities(['2.00'])).toThrow(RangeError);
    expect(() => bookmakerMargin([])).toThrow(RangeError);
    expect(() => impliedProbability('1.00')).toThrow(/greater than 1/);
    expect(() => impliedProbability('abc')).toThrow(RangeError);
    expect(() => expectedValue('1.2', '2.00')).toThrow(/between 0 and 1/);
  });

  it('potential return is stake times odds, 2 dp', () => {
    expect(potentialReturn({ amount: '5.00', currency: 'EUR' }, '5.00')).toEqual({ amount: '25.00', currency: 'EUR' });
    expect(potentialReturn({ amount: '3.33', currency: 'EUR' }, '1.85')).toEqual({ amount: '6.16', currency: 'EUR' });
    expect(() => potentialReturn({ amount: '-1', currency: 'EUR' }, '2.00')).toThrow();
  });

  it('relative odds change', () => {
    expect(relativeOddsChange('5.00', '4.80')).toBe('-0.0400');
    expect(relativeOddsChange('5.00', '5.25')).toBe('0.0500');
    expect(relativeOddsChange('2.00', '2.00')).toBe('0.0000');
  });

  it('probability to plain fraction', () => {
    expect(probabilityToFraction('0.28')).toBe('28 in 100');
    expect(probabilityToFraction('0.2849')).toBe('28 in 100');
    expect(probabilityToFraction('0')).toBe('0 in 100');
    expect(probabilityToFraction('0.001')).toBe('less than 1 in 100');
    expect(probabilityToFraction('0.999')).toBe('more than 99 in 100');
    expect(probabilityToFraction('1')).toBe('100 in 100');
  });
});

describe('rounding policy', () => {
  it('uses banker rounding for 4 dp and money, and rounds stakes down', () => {
    expect(fmt4(new D('0.12345'))).toBe('0.1234');
    expect(fmt4(new D('0.12355'))).toBe('0.1236');
    expect(fmtMoney(new D('2.675'))).toBe('2.68');
    expect(fmtMoney(new D('2.665'))).toBe('2.66');
    expect(fmtStake(new D('9.999'))).toBe('9.99');
    expect(fmt4(new D('-0.00001'))).toBe('0.0000');
  });
});
