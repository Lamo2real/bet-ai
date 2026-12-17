import { describe, expect, it } from 'vitest';
import { acceptBlockReason, formatChance, returnFor, returnForTerms, type AcceptBlockInput } from './recFormat';
import { demoRecommendation } from '../testing/fixtures';
import { withNothingPlaced } from './acceptSteps';

const eur = (amount: string) => ({ amount, currency: 'EUR' });

describe('returnFor', () => {
  it('rounds to the cent like the backend (ROUND_HALF_EVEN), not down', () => {
    // 5.45 x 2.24 = 12.208: the server shows EUR 12.21, so the sheet must too.
    expect(returnFor({ amount: '5.45', currency: 'EUR' }, '2.24')).toEqual({ amount: '12.21', currency: 'EUR' });
    // Exactly half a cent goes to the even cent: 0.25 x 1.30 = 0.325 -> 0.32, 0.25 x 1.10 = 0.275 -> 0.28.
    expect(returnFor({ amount: '0.25', currency: 'EUR' }, '1.30')?.amount).toBe('0.32');
    expect(returnFor({ amount: '0.25', currency: 'EUR' }, '1.10')?.amount).toBe('0.28');
  });

  it('is null, never a made-up 0.00, when a figure is not a number', () => {
    expect(returnFor({ amount: '5.00', currency: 'EUR' }, 'abc')).toBeNull();
    expect(returnFor({ amount: '', currency: 'EUR' }, '2.00')).toBeNull();
  });
});

describe('formatChance', () => {
  it('is one format: the percent, then the picture in brackets', () => {
    expect(formatChance('0.28')).toBe('28% (about 1 in 4)');
    expect(formatChance('0.47')).toBe('47% (about 5 in 10)');
    expect(formatChance(null)).toBe('Not available');
  });
});

describe('acceptBlockReason', () => {
  const base: AcceptBlockInput = {
    status: 'AWAITING_USER',
    expired: false,
    lockedUnknown: false,
    lockedSending: false,
    globalStop: false,
    marketStatus: 'OPEN',
  };

  it('is null when the pick can be accepted', () => {
    expect(acceptBlockReason(base)).toBeNull();
  });

  it('says why, first reason first', () => {
    expect(acceptBlockReason({ ...base, status: 'ACCEPTED', lockedUnknown: true })?.kind).toBe('status');
    expect(acceptBlockReason({ ...base, lockedUnknown: true, lockedSending: true, globalStop: true })).toEqual({
      kind: 'unsure',
      text: "We don't know yet if the bet went through. You can't place it again until we know.",
    });
    expect(acceptBlockReason({ ...base, lockedSending: true, globalStop: true })?.kind).toBe('sending');
    expect(acceptBlockReason({ ...base, globalStop: true, marketStatus: 'CLOSED' })?.kind).toBe('stopped');
    expect(acceptBlockReason({ ...base, marketStatus: 'SUSPENDED' })?.kind).toBe('paused');
    expect(acceptBlockReason({ ...base, marketStatus: 'CLOSED' })?.kind).toBe('closed');
  });

  it('an unclear answer still shows after the deadline; a plain run-out leaves it to the card note', () => {
    expect(acceptBlockReason({ ...base, expired: true, lockedUnknown: true })?.kind).toBe('unsure');
    expect(acceptBlockReason({ ...base, expired: true, globalStop: true })).toBeNull();
  });
});

describe('returnFor exact halves', () => {
  it('goes to the even cent', () => {
    expect(returnFor(eur('1.00'), '2.125')).toEqual(eur('2.12'));
    expect(returnFor(eur('1.00'), '2.135')).toEqual(eur('2.14'));
    expect(returnFor(eur('10.00'), '1.50')).toEqual(eur('15.00'));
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

  it('is null for changed terms that are not a number', () => {
    expect(returnForTerms(rec, eur('5.45'), 'abc')).toBeNull();
  });
});

describe('withNothingPlaced', () => {
  it('says "Nothing was placed." exactly once', () => {
    const api = 'The odds dropped from 3.10 to 2.40. That is more than your allowed 3% drop, so please check again. Nothing was placed.';
    expect(withNothingPlaced(api)).toBe(api);
    expect(withNothingPlaced('The odds dropped.')).toBe('The odds dropped. Nothing was placed.');
  });
});
