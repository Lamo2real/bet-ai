import { describe, expect, it } from 'vitest';
import { type RiskInput, checkRisk } from './risk.js';
import { defaultSettings, mergeSettings } from './settings.js';
import type { Settings } from './schemas.js';
import { NOW } from './testing/fixtures.js';

const eur = (amount: string) => ({ amount, currency: 'EUR' });

const ok = (over: Partial<RiskInput> = {}, settings: Settings = defaultSettings()): RiskInput => ({
  settings,
  stake: eur('5.00'),
  openExposure: eur('10.00'),
  todaysLoss: eur('0.00'),
  betsToday: 1,
  confidence: 75,
  expectedValue: '0.4000',
  recommendationCreatedAt: '2026-11-29T17:50:00Z',
  now: NOW,
  bookmaker: 'DemoBook Alpha',
  competition: 'Demo Premier League',
  market: 'PLAYER_SHOTS_ON_TARGET',
  ...over,
});

const code = (input: RiskInput) => {
  const r = checkRisk(input);
  return r.ok ? 'OK' : r.code;
};

describe('checkRisk', () => {
  it('passes a normal bet', () => {
    expect(checkRisk(ok())).toEqual({ ok: true });
  });

  it('GLOBAL_STOP comes first, with a plain message', () => {
    const s = mergeSettings(defaultSettings(), { money: { globalStop: true } });
    const r = checkRisk(ok({ stake: eur('999.00') }, s));
    expect(r).toEqual({ ok: false, code: 'GLOBAL_STOP', message: 'Betting is paused because the STOP BETTING switch is on.' });
  });

  it('CURRENCY_MISMATCH', () => {
    expect(code(ok({ stake: { amount: '5.00', currency: 'USD' } }))).toBe('CURRENCY_MISMATCH');
  });

  it('INVALID_STAKE', () => {
    expect(code(ok({ stake: eur('0.00') }))).toBe('INVALID_STAKE');
  });

  it('MAX_STAKE', () => {
    expect(code(ok({ stake: eur('10.01') }))).toBe('MAX_STAKE');
    expect(code(ok({ stake: eur('10.00'), openExposure: eur('0.00') }))).toBe('OK');
  });

  it('MAX_EXPOSURE', () => {
    expect(code(ok({ openExposure: eur('46.00') }))).toBe('MAX_EXPOSURE');
    expect(code(ok({ openExposure: eur('45.00') }))).toBe('OK');
  });

  it('DAILY_LOSS counts the worst case of this bet losing too', () => {
    expect(code(ok({ todaysLoss: eur('21.00') }))).toBe('DAILY_LOSS');
    expect(code(ok({ todaysLoss: eur('20.00') }))).toBe('OK');
  });

  it('MAX_BETS_PER_DAY', () => {
    expect(code(ok({ betsToday: 5 }))).toBe('MAX_BETS_PER_DAY');
    expect(code(ok({ betsToday: 4 }))).toBe('OK');
  });

  it('LOW_CONFIDENCE', () => {
    expect(code(ok({ confidence: 59 }))).toBe('LOW_CONFIDENCE');
  });

  it('LOW_VALUE', () => {
    expect(code(ok({ expectedValue: '0.0499' }))).toBe('LOW_VALUE');
    expect(code(ok({ expectedValue: '0.0500' }))).toBe('OK');
  });

  it('TOO_OLD', () => {
    expect(code(ok({ recommendationCreatedAt: '2026-11-29T17:29:00Z' }))).toBe('TOO_OLD');
  });

  it('BOOKMAKER_NOT_ALLOWED only when a list is set', () => {
    const s = mergeSettings(defaultSettings(), { picks: { bookmakers: ['DemoBook Beta'] } });
    expect(code(ok({}, s))).toBe('BOOKMAKER_NOT_ALLOWED');
    expect(code(ok())).toBe('OK');
  });

  it('COMPETITION_NOT_ALLOWED only when a list is set', () => {
    const s = mergeSettings(defaultSettings(), { picks: { competitions: ['Demo Cup'] } });
    expect(code(ok({}, s))).toBe('COMPETITION_NOT_ALLOWED');
  });

  it('MARKET_NOT_ALLOWED', () => {
    const s = mergeSettings(defaultSettings(), { picks: { markets: ['ANYTIME_GOALSCORER'] } });
    expect(code(ok({}, s))).toBe('MARKET_NOT_ALLOWED');
  });

  it('messages contain no em or en dashes', () => {
    const s = mergeSettings(defaultSettings(), { money: { globalStop: true } });
    const inputs = [ok({}, s), ok({ stake: eur('11.00') }), ok({ openExposure: eur('49.00') }), ok({ confidence: 1 })];
    for (const i of inputs) {
      const r = checkRisk(i);
      if (!r.ok) expect(r.message).not.toMatch(/[–—]|--/);
    }
  });
});
