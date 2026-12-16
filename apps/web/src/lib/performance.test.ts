import { describe, expect, it } from 'vitest';
import {
  MIN_FINISHED_BETS,
  VERDICT_TEXT,
  aboutCount,
  betsNeededBasisText,
  betsNeededText,
  marginText,
  notTakenByStrategy,
  overviewRoiText,
  progressPercent,
  rangeText,
  withRange,
} from './performance';

describe('overviewRoiText', () => {
  const fmt = (r: string) => `+${r}%`;
  it('shows no percentage below the threshold', () => {
    const t = overviewRoiText(4, '0.525', fmt);
    expect(t.value).toBe('Too early to tell');
    expect(t.hint).toBe('Only 4 finished');
    expect(t.value).not.toMatch(/%/);
  });
  it('says so when there are no finished bets', () => {
    expect(overviewRoiText(0, null, fmt).hint).toBe('No finished bets yet');
  });
  it('shows the percentage from the threshold up', () => {
    expect(overviewRoiText(MIN_FINISHED_BETS - 1, '0.1', fmt).early).toBe(true);
    expect(overviewRoiText(MIN_FINISHED_BETS, '0.1', fmt)).toEqual({ value: '+0.1%', hint: 'On finished bets', early: false });
  });
});

describe('notTakenByStrategy', () => {
  const rec = (status: string, ...keys: string[]) =>
    ({ status, strategies: keys.map((key) => ({ key, name: key, version: '1' })) }) as never;
  it('counts only skipped and expired picks, not the ones still waiting', () => {
    const m = notTakenByStrategy([
      rec('AWAITING_USER', 'a'),
      rec('AWAITING_USER', 'a'),
      rec('ACCEPTED', 'a'),
      rec('REJECTED', 'a', 'b'),
      rec('EXPIRED', 'b'),
      rec('INVALIDATED', 'a'),
    ]);
    expect(m.get('a')).toBe(1);
    expect(m.get('b')).toBe(2);
  });
});

describe('evidence helpers', () => {
  it('rounds "about" counts to two significant digits', () => {
    expect(aboutCount(2496)).toBe(2500);
    expect(aboutCount(4836)).toBe(4800);
    expect(aboutCount(103331)).toBe(100000);
    expect(aboutCount(87)).toBe(87);
  });

  it('writes the progress line in plain words', () => {
    expect(betsNeededText(312, 2496)).toBe('312 of about 2,500 needed');
    expect(betsNeededText(0, null)).toBe('No finished bets yet');
    expect(progressPercent('0.1248')).toBeCloseTo(12.48);
    expect(progressPercent('1.5')).toBe(100);
    expect(progressPercent(null)).toBe(0);
  });

  it('shows a value with its range and the margin in words', () => {
    expect(withRange('0.0213', { lower: '0.005', upper: '0.036' })).toBe('+2.1% (likely +0.5% to +3.6%)');
    expect(withRange(null, null)).toBe('Not available');
    expect(rangeText(null)).toBeNull();
    expect(marginText(true)).toBe('Beats the margin');
    expect(marginText(false)).toBe('Does not beat the margin');
    expect(marginText(null)).toBe('Not known yet');
  });

  it('says where bets needed comes from', () => {
    expect(betsNeededBasisText(7712, 'PLANNING_EDGE', '0.0400', '2.9000')).toBe(
      'About 7,700 finished bets are needed before profit can show skill rather than luck (assuming a 4.0% edge at average odds of 2.90).',
    );
    expect(betsNeededBasisText(500, 'MEASURED_CLV', '0.0350', null)).toContain('measured price lead of 3.5%');
    expect(betsNeededBasisText(null, null, null, null)).toBeNull();
  });

  it('never words a verdict as a promise', () => {
    for (const v of Object.values(VERDICT_TEXT)) {
      expect(v.label).not.toMatch(/guarantee|profit|sure|certain/i);
    }
    expect(VERDICT_TEXT.EDGE_LIKELY.tone).toBe('positive');
    expect(VERDICT_TEXT.NEGATIVE.tone).toBe('negative');
  });
});
