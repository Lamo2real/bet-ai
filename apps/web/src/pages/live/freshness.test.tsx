import { afterEach, describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { LINEUP_FRESH_DEFAULT_MS, LINEUP_FRESH_NEAR_KICKOFF_MS, lineupFreshness, resetSeenRows, useNewRows } from './freshness';

const MIN = 60_000;
const kickoff = '2026-12-14T12:00:00Z';
const at = (iso: string) => Date.parse(iso);

afterEach(() => resetSeenRows());

describe('lineupFreshness', () => {
  it('uses the 6 hour window before the last hour and steps in whole minutes', () => {
    const f = lineupFreshness('2026-12-14T08:00:00Z', kickoff, at('2026-12-14T08:30:40Z'));
    expect(f.windowMs).toBe(LINEUP_FRESH_DEFAULT_MS);
    expect(f.expired).toBe(false);
    // 30 min 40 s counts as 30 whole minutes: the line moves once a minute, never every second.
    expect(f.used).toBe((30 * MIN) / LINEUP_FRESH_DEFAULT_MS);
  });

  it('uses the 15 minute window within an hour of kick-off and says expired at the limit', () => {
    const fresh = lineupFreshness('2026-12-14T11:10:00Z', kickoff, at('2026-12-14T11:24:59Z'));
    expect(fresh.windowMs).toBe(LINEUP_FRESH_NEAR_KICKOFF_MS);
    expect(fresh.expired).toBe(false);
    const stale = lineupFreshness('2026-12-14T11:10:00Z', kickoff, at('2026-12-14T11:25:00Z'));
    expect(stale.expired).toBe(true);
    expect(stale.used).toBe(1);
  });

  it('stops tracking once the match is live, finished or past kick-off: no Expired state', () => {
    const old = '2026-12-14T09:00:00Z';
    for (const status of ['LIVE', 'FINISHED', 'POSTPONED', 'CANCELLED']) {
      const f = lineupFreshness(old, kickoff, at('2026-12-14T13:00:00Z'), status);
      expect(f.tracked).toBe(false);
      expect(f.expired).toBe(false);
    }
    // A fixture still marked SCHEDULED after its kick-off time is not tracked either.
    expect(lineupFreshness(old, kickoff, at('2026-12-14T12:30:00Z'), 'SCHEDULED').tracked).toBe(false);
    expect(lineupFreshness(old, kickoff, at('2026-12-14T11:00:00Z'), 'SCHEDULED').tracked).toBe(true);
  });

  it('never goes below zero for a clock that is slightly behind', () => {
    expect(lineupFreshness('2026-12-14T08:01:00Z', kickoff, at('2026-12-14T08:00:00Z')).used).toBe(0);
  });
});

describe('useNewRows', () => {
  it('marks every row new on first arrival, only added rows on refetch, none on a revisit', () => {
    const first = renderHook(({ keys }) => useNewRows(keys), { initialProps: { keys: ['a', 'b'] } });
    expect([...first.result.current]).toEqual(['a', 'b']);
    first.rerender({ keys: ['a', 'b', 'c'] });
    expect([...first.result.current]).toEqual(['c']);
    first.unmount();
    const revisit = renderHook(() => useNewRows(['a', 'b', 'c']));
    expect(revisit.result.current.size).toBe(0);
  });
});
