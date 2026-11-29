import { describe, expect, it } from 'vitest';
import {
  formatDuration,
  formatEv,
  formatKickoff,
  formatMoney,
  formatOdds,
  formatPercent,
  formatProbabilityPlain,
  formatRelative,
  timeAgo,
} from './format';

const NOW = new Date('2026-11-29T12:00:00Z');

describe('formatKickoff', () => {
  it('shows local time in the given zone and a relative label', () => {
    const k = formatKickoff('2026-11-29T14:15:00Z', 'Europe/Stockholm', NOW);
    expect(k.absolute).toBe('Sun 29 Nov, 15:15');
    expect(k.relative).toBe('in 2 h 15 min');
    expect(k.label).toBe('Sun 29 Nov, 15:15 (in 2 h 15 min)');
    expect(k.started).toBe(false);
  });

  it('says when a match already started', () => {
    const k = formatKickoff('2026-11-29T11:40:00Z', 'UTC', NOW);
    expect(k.relative).toBe('started 20 min ago');
    expect(k.started).toBe(true);
  });

  it('respects other time zones', () => {
    expect(formatKickoff('2026-11-29T14:00:00Z', 'America/New_York', NOW).absolute).toBe('Sun 29 Nov, 09:00');
  });

  it('handles bad input without throwing', () => {
    expect(formatKickoff('not a date', 'UTC', NOW).absolute).toBe('Unknown time');
  });
});

describe('durations and relative time', () => {
  it('formats durations', () => {
    expect(formatDuration(45 * 60000)).toBe('45 min');
    expect(formatDuration(60 * 60000)).toBe('1 h');
    expect(formatDuration(135 * 60000)).toBe('2 h 15 min');
    expect(formatDuration(3 * 86400000)).toBe('3 days');
    expect(formatDuration(10000)).toBe('less than a minute');
  });

  it('formats relative moments', () => {
    expect(formatRelative('2026-11-29T12:30:00Z', NOW)).toBe('in 30 min');
    expect(formatRelative('2026-11-29T11:00:00Z', NOW)).toBe('1 h ago');
    expect(formatRelative('2026-11-29T12:00:20Z', NOW)).toBe('now');
  });

  it('timeAgo', () => {
    expect(timeAgo('2026-11-29T11:59:40Z', NOW)).toBe('just now');
    expect(timeAgo('2026-11-29T11:55:00Z', NOW)).toBe('5 min ago');
    expect(timeAgo('2026-11-29T09:00:00Z', NOW)).toBe('3 h ago');
    expect(timeAgo('2026-11-28T10:00:00Z', NOW)).toBe('1 day ago');
    expect(timeAgo('2026-11-26T10:00:00Z', NOW)).toBe('3 days ago');
    expect(timeAgo(null, NOW)).toBe('never');
  });
});

describe('formatMoney', () => {
  it('uses the currency code, 2 decimals and grouping', () => {
    expect(formatMoney({ amount: '10', currency: 'EUR' })).toBe('EUR 10.00');
    expect(formatMoney({ amount: '1234567.5', currency: 'EUR' })).toBe('EUR 1,234,567.50');
    expect(formatMoney({ amount: '25', currency: 'USDT' })).toBe('USDT 25.00');
  });

  it('handles signs', () => {
    expect(formatMoney({ amount: '-5.5', currency: 'EUR' })).toBe('-EUR 5.50');
    expect(formatMoney({ amount: '5.5', currency: 'EUR' }, { signed: true })).toBe('+EUR 5.50');
    expect(formatMoney({ amount: '0', currency: 'EUR' }, { signed: true })).toBe('EUR 0.00');
  });

  it('rounds half up without float errors', () => {
    expect(formatMoney({ amount: '1.005', currency: 'EUR' })).toBe('EUR 1.01');
    expect(formatMoney({ amount: '0.1', currency: 'EUR' })).toBe('EUR 0.10');
  });

  it('is safe with missing or bad values', () => {
    expect(formatMoney(null)).toBe('Not available');
    expect(formatMoney({ amount: 'abc', currency: 'EUR' })).toBe('Not available');
  });
});

describe('formatOdds and formatPercent', () => {
  it('odds always have 2 decimals', () => {
    expect(formatOdds('5')).toBe('5.00');
    expect(formatOdds('3.456')).toBe('3.46');
    expect(formatOdds(null)).toBe('Not available');
  });

  it('percent', () => {
    expect(formatPercent('0.052')).toBe('5.2%');
    expect(formatPercent('0.052', { signed: true })).toBe('+5.2%');
    expect(formatPercent('-0.1234', { dp: 2 })).toBe('-12.34%');
    expect(formatPercent('0')).toBe('0.0%');
  });
});

describe('formatProbabilityPlain', () => {
  it('gives a percent and a "1 in N" picture', () => {
    expect(formatProbabilityPlain('0.28')).toBe('28%, about 1 in 4');
    expect(formatProbabilityPlain('0.25')).toBe('25%, about 1 in 4');
    expect(formatProbabilityPlain('0.1')).toBe('10%, about 1 in 10');
  });

  it('uses "out of 10" from 50% up', () => {
    expect(formatProbabilityPlain('0.5')).toBe('50%, about 5 in 10');
    expect(formatProbabilityPlain('0.72')).toBe('72%, about 7 in 10');
    expect(formatProbabilityPlain('0.97')).toBe('97%, almost certain');
  });

  it('edges', () => {
    expect(formatProbabilityPlain('0')).toBe('0%, practically never');
    expect(formatProbabilityPlain('1')).toBe('100%, certain');
    expect(formatProbabilityPlain('0.004')).toBe('less than 1%, about 1 in 250');
    expect(formatProbabilityPlain('1.2')).toBe('Not available');
  });
});

describe('formatEv', () => {
  it('reads as an estimate per 1 unit', () => {
    expect(formatEv('0.4000')).toBe('+40% expected return per 1 EUR, an estimate');
    expect(formatEv('-0.12', 'SEK')).toBe('-12% expected return per 1 SEK, an estimate');
    expect(formatEv(undefined)).toBe('Not available');
  });
});
