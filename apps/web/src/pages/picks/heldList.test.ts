import { describe, expect, it } from 'vitest';
import type { Recommendation } from '../../api/types';
import { demoRecommendation } from '../../components/features/testing/fixtures';
import { ARRIVAL_CAP, arrivalIndex, commitHeld, groupByMatch, hasRunOut, heldPillLabel, reconcileHeld } from './heldList';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
const rec = (id: string, expiresInMin = 30): Recommendation => demoRecommendation({ id, expiresAtUtc: at(expiresInMin) });
const ids = (list: Recommendation[]) => list.map((r) => r.id);

describe('heldList', () => {
  it('the first answer, and a new filter, show the list as it is', () => {
    const first = reconcileHeld(null, 'k1', [rec('a'), rec('b')], NOW);
    expect(ids(first.shown)).toEqual(['a', 'b']);
    const refiltered = reconcileHeld(first, 'k2', [rec('c')], NOW);
    expect(ids(refiltered.shown)).toEqual(['c']);
    expect(refiltered.held).toEqual([]);
  });

  it('holds new picks back instead of inserting them above the card in view', () => {
    const s0 = reconcileHeld(null, 'k', [rec('a'), rec('b')], NOW);
    const s1 = reconcileHeld(s0, 'k', [rec('new'), rec('a'), rec('b')], NOW);
    expect(ids(s1.shown)).toEqual(['a', 'b']);
    expect(ids(s1.held)).toEqual(['new']);
  });

  it('keeps a pick whose accept sheet is open, even when the server dropped it, until the sheet closes', () => {
    const s0 = reconcileHeld(null, 'k', [rec('a'), rec('b')], NOW);
    // The bet was placed: the poll no longer lists "a" (it is not waiting any more).
    const s1 = reconcileHeld(s0, 'k', [rec('b')], NOW, new Set(['a']));
    expect(ids(s1.shown)).toEqual(['a', 'b']);
    // The sheet closed: the next fold lets it go.
    const s2 = reconcileHeld(s1, 'k', [rec('b')], NOW, new Set());
    expect(ids(s2.shown)).toEqual(['b']);
  });

  it('keeps a pick that ran out of time in place, even when the server dropped it', () => {
    const s0 = reconcileHeld(null, 'k', [rec('a', -1), rec('b')], NOW);
    const s1 = reconcileHeld(s0, 'k', [rec('b')], NOW);
    expect(ids(s1.shown)).toEqual(['a', 'b']);
  });

  it('lets anything else the server dropped leave at once (accepted, skipped and sent)', () => {
    const s0 = reconcileHeld(null, 'k', [rec('a'), rec('b')], NOW);
    const s1 = reconcileHeld(s0, 'k', [rec('b')], NOW);
    expect(ids(s1.shown)).toEqual(['b']);
  });

  it('a manual refresh lets the ran-out picks leave, brings the held ones in, and keeps the cleared ones away', () => {
    const s0 = reconcileHeld(null, 'k', [rec('a', -1), rec('b')], NOW);
    const s1 = reconcileHeld(s0, 'k', [rec('n1'), rec('a', -1), rec('b')], NOW);
    const { next, arrived } = commitHeld(s1, [rec('n1'), rec('a', -1), rec('b')], NOW);
    expect(ids(next.shown)).toEqual(['n1', 'b']);
    expect(arrived).toEqual(['n1']);
    // The server still lists "a" (as waiting): it does not come back as a "new" pick.
    const s2 = reconcileHeld(next, 'k', [rec('n1'), rec('a', -1), rec('b')], NOW);
    expect(ids(s2.shown)).toEqual(['n1', 'b']);
    expect(s2.held).toEqual([]);
  });

  it('nothing on screen: new picks come straight in', () => {
    const s0 = reconcileHeld(null, 'k', [], NOW);
    const s1 = reconcileHeld(s0, 'k', [rec('a')], NOW);
    expect(ids(s1.shown)).toEqual(['a']);
  });

  it('pill words, plain and singular or plural', () => {
    expect(heldPillLabel(1, 0)).toBe('1 new pick, show it');
    expect(heldPillLabel(3, 2)).toBe('3 new picks, show them');
    expect(heldPillLabel(0, 1)).toBe('Clear the pick that ran out of time');
    expect(heldPillLabel(0, 2)).toBe('Clear 2 picks that ran out of time');
    expect(heldPillLabel(0, 0)).toBeNull();
  });

  it('only the first 5 arrivals get a staggered entrance', () => {
    const came = ['a', 'b', 'c', 'd', 'e', 'f'];
    expect(came.map((id) => arrivalIndex(came, id))).toEqual([0, 1, 2, 3, 4, null]);
    expect(ARRIVAL_CAP).toBe(5);
    expect(arrivalIndex(came, 'zz')).toBeNull();
  });

  it('hasRunOut compares instants, at the boundary too', () => {
    expect(hasRunOut({ expiresAtUtc: at(0) }, NOW)).toBe(true);
    expect(hasRunOut({ expiresAtUtc: at(1) }, NOW)).toBe(false);
  });

  it('groups picks by match, in the order each match first appears, and keeps list order inside a match', () => {
    const inMatch = (id: string, fixtureId: string) => {
      const r = rec(id);
      return { ...r, fixture: { ...r.fixture, id: fixtureId } };
    };
    const grouped = groupByMatch([inMatch('a', 'm1'), inMatch('b', 'm2'), inMatch('c', 'm1'), inMatch('d', 'm2'), inMatch('e', 'm3')]);
    expect(grouped.map((g) => g.rec.id)).toEqual(['a', 'c', 'b', 'd', 'e']);
    expect(grouped.map((g) => g.firstOfMatch)).toEqual([true, false, true, false, true]);
  });
});
