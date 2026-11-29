import { describe, expect, it } from 'vitest';
import { computeStake, kellyFraction } from './stake.js';
import { defaultSettings, mergeSettings } from './settings.js';

const eur = (amount: string) => ({ amount, currency: 'EUR' });
const base = { bankroll: eur('1000.00'), available: eur('500.00'), probability: '0.28', odds: '5.00' };

describe('computeStake', () => {
  it('FIXED uses the fixed amount', () => {
    const r = computeStake({ ...base, settings: defaultSettings() });
    expect(r.stake).toEqual(eur('5.00'));
    expect(r.cappedBy).toBeNull();
    expect(r.explanation).toContain('fixed stake');
  });

  it('FIXED is capped by max stake per bet', () => {
    const s = mergeSettings(defaultSettings(), { money: { stake: { fixedAmount: '25.00' } } });
    const r = computeStake({ ...base, settings: s });
    expect(r.stake).toEqual(eur('10.00'));
    expect(r.uncappedAmount).toBe('25.00');
    expect(r.cappedBy).toBe('MAX_STAKE_PER_BET');
  });

  it('is capped by available balance', () => {
    const r = computeStake({ ...base, available: eur('3.50'), settings: defaultSettings() });
    expect(r.stake).toEqual(eur('3.50'));
    expect(r.cappedBy).toBe('AVAILABLE_BALANCE');
  });

  it('negative available balance gives stake 0', () => {
    const r = computeStake({ ...base, available: eur('-2.00'), settings: defaultSettings() });
    expect(r.stake).toEqual(eur('0.00'));
  });

  it('PERCENT_OF_BANKROLL treats the value as a percentage and rounds down', () => {
    const s = mergeSettings(defaultSettings(), { money: { stake: { method: 'PERCENT_OF_BANKROLL', percentOfBankroll: '0.75' } } });
    const r = computeStake({ ...base, bankroll: eur('1234.56'), settings: s });
    // 0.75% of 1234.56 = 9.2592, rounded down
    expect(r.stake).toEqual(eur('9.25'));
  });

  it('FRACTIONAL_KELLY uses f* = (pO - 1) / (O - 1) times the fraction', () => {
    expect(kellyFraction('0.28', '5.00')).toBe('0.100000');
    const s = mergeSettings(defaultSettings(), {
      money: { stake: { method: 'FRACTIONAL_KELLY', kellyFraction: '0.25' }, limits: { maxStakePerBet: '100.00' } },
    });
    const r = computeStake({ ...base, settings: s });
    // 1000 * 0.10 * 0.25 = 25.00
    expect(r.stake).toEqual(eur('25.00'));
    expect(r.explanation).toContain('Kelly');
  });

  it('FRACTIONAL_KELLY is never negative', () => {
    const s = mergeSettings(defaultSettings(), { money: { stake: { method: 'FRACTIONAL_KELLY' } } });
    const r = computeStake({ ...base, probability: '0.10', settings: s });
    expect(r.stake).toEqual(eur('0.00'));
    expect(r.explanation).toContain('no edge');
  });

  it('FRACTIONAL_KELLY is capped by max stake', () => {
    const s = mergeSettings(defaultSettings(), { money: { stake: { method: 'FRACTIONAL_KELLY' } } });
    const r = computeStake({ ...base, settings: s });
    expect(r.stake).toEqual(eur('10.00'));
    expect(r.cappedBy).toBe('MAX_STAKE_PER_BET');
  });

  it('refuses a currency mismatch', () => {
    expect(() => computeStake({ ...base, bankroll: { amount: '100', currency: 'USD' }, settings: defaultSettings() })).toThrow(/USD/);
  });

  it('unknown available balance applies only the max stake cap', () => {
    const r = computeStake({ ...base, available: null, settings: defaultSettings() });
    expect(r.stake).toEqual(eur('5.00'));
  });
});
