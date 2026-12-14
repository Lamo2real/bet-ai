import { describe, expect, it } from 'vitest';
import {
  formatTimeLeft,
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
  it('gives a percent and a "1 in N" picture below 35%', () => {
    expect(formatProbabilityPlain('0.28')).toBe('28%, about 1 in 4');
    expect(formatProbabilityPlain('0.25')).toBe('25%, about 1 in 4');
    expect(formatProbabilityPlain('0.1')).toBe('10%, about 1 in 10');
    expect(formatProbabilityPlain('0.01')).toBe('1%, about 1 in 100');
    expect(formatProbabilityPlain('0.05')).toBe('5%, about 1 in 20');
    expect(formatProbabilityPlain('0.33')).toBe('33%, about 1 in 3');
  });

  it('uses tenths from 35% to 65%, never "1 in 2" (a coin flip)', () => {
    expect(formatProbabilityPlain('0.35')).toBe('35%, about 4 in 10');
    expect(formatProbabilityPlain('0.4033')).toBe('40%, about 4 in 10');
    expect(formatProbabilityPlain('0.45')).toBe('45%, about 5 in 10');
    expect(formatProbabilityPlain('0.49')).toBe('49%, about 5 in 10');
    expect(formatProbabilityPlain('0.5')).toBe('50%, about 5 in 10');
    expect(formatProbabilityPlain('0.5128')).toBe('51%, about 5 in 10');
    expect(formatProbabilityPlain('0.65')).toBe('65%, about 7 in 10');
  });

  it('uses "out of 10" above 65%', () => {
    expect(formatProbabilityPlain('0.72')).toBe('72%, about 7 in 10');
    expect(formatProbabilityPlain('0.9')).toBe('90%, about 9 in 10');
    expect(formatProbabilityPlain('0.97')).toBe('97%, almost certain');
    expect(formatProbabilityPlain('0.99')).toBe('99%, almost certain');
  });

  it('gives every decile its own plain picture', () => {
    const expected: Record<string, string> = {
      '0.1': '10%, about 1 in 10',
      '0.2': '20%, about 1 in 5',
      '0.3': '30%, about 1 in 3',
      '0.4': '40%, about 4 in 10',
      '0.5': '50%, about 5 in 10',
      '0.6': '60%, about 6 in 10',
      '0.7': '70%, about 7 in 10',
      '0.8': '80%, about 8 in 10',
      '0.9': '90%, about 9 in 10',
    };
    for (const [p, text] of Object.entries(expected)) expect(formatProbabilityPlain(p)).toBe(text);
  });

  it('the picture is never more than 5 points away from the real chance, and never "1 in 2"', () => {
    for (let i = 1; i <= 99; i++) {
      const p = i / 100;
      const text = formatProbabilityPlain(p.toFixed(2));
      expect(text, `p=${p}`).not.toMatch(/1 in 2$/);
      const one = text.match(/about 1 in (\d+)$/);
      const ten = text.match(/about (\d+) in 10$/);
      if (one) expect(Math.abs(1 / Number(one[1]) - p), `p=${p} ${text}`).toBeLessThanOrEqual(0.0501);
      else if (ten) expect(Math.abs(Number(ten[1]) / 10 - p), `p=${p} ${text}`).toBeLessThanOrEqual(0.0501);
      else expect(text, `p=${p}`).toMatch(/almost certain/);
    }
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

describe('formatTimeLeft', () => {
  const now = new Date('2026-01-10T12:00:00Z');
  it('says how long is left while more than a minute remains', () => {
    expect(formatTimeLeft('2026-01-10T13:30:00Z', now)).toEqual({ text: 'Open for 1 h 30 min', expired: false });
  });
  it('says under a minute in the last minute', () => {
    expect(formatTimeLeft('2026-01-10T12:00:30Z', now)).toEqual({ text: 'Closes in under a minute', expired: false });
  });
  it('turns into the expiry state once the time has passed', () => {
    expect(formatTimeLeft('2026-01-10T12:00:00Z', now)).toEqual({ text: 'Ran out of time', expired: true });
    expect(formatTimeLeft('2026-01-10T11:57:00Z', now)).toEqual({ text: 'Ran out of time', expired: true });
  });
  it('never prints a broken sentence for a bad timestamp', () => {
    expect(formatTimeLeft('not a date', now)).toEqual({ text: 'Closing time not known', expired: false });
  });
});
