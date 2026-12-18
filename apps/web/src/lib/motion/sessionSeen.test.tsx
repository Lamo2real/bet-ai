import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { hasSeen, resetSessionSeen, useNewKeys, useSeenOnce } from './sessionSeen';

describe('useNewKeys', () => {
  it('marks every key new on first arrival, only added keys on refetch, none on a revisit', () => {
    const first = renderHook(({ keys }) => useNewKeys(keys), { initialProps: { keys: ['a', 'b'] } });
    expect([...first.result.current]).toEqual(['a', 'b']);
    first.rerender({ keys: ['a', 'b', 'c'] });
    expect([...first.result.current]).toEqual(['c']);
    first.unmount();
    const revisit = renderHook(() => useNewKeys(['a', 'b', 'c']));
    expect(revisit.result.current.size).toBe(0);
  });
});

describe('useSeenOnce', () => {
  it('is true on the first mount of a key only, and resetSessionSeen forgets it', () => {
    const first = renderHook(() => useSeenOnce('list'));
    expect(first.result.current).toBe(true);
    first.unmount();
    expect(renderHook(() => useSeenOnce('list')).result.current).toBe(false);
    resetSessionSeen();
    expect(hasSeen('list')).toBe(false);
  });
});
