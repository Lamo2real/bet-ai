import { describe, expect, it } from 'vitest';
import { MIN_VISIBLE_PX, pickActive } from './stickyBar';

describe('pickActive', () => {
  it('the card with the most of itself on screen wins', () => {
    expect(pickActive(new Map([['a', 200], ['b', 500]]))).toBe('b');
    expect(pickActive(new Map([['a', 700], ['b', 100]]))).toBe('a');
  });
  it('a card that only just peeks in does not get a bar', () => {
    expect(pickActive(new Map([['a', 40]]))).toBeNull();
    expect(pickActive(new Map([['a', MIN_VISIBLE_PX]]))).toBe('a');
  });
  it('exactly one card is active, never two', () => {
    const heights = new Map([['a', 380], ['b', 380], ['c', 120]]);
    const winner = pickActive(heights);
    expect(winner).toBe('a');
    expect([...heights.keys()].filter((k) => k === winner)).toHaveLength(1);
  });
  it('nothing visible means nothing sticks', () => {
    expect(pickActive(new Map())).toBeNull();
  });
});
