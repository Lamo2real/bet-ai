import { describe, expect, it } from 'vitest';
import { MIN_FINISHED_BETS, notTakenByStrategy, overviewRoiText } from './performance';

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
