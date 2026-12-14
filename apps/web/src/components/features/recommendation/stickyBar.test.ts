import { describe, expect, it } from 'vitest';
import { MIN_VISIBLE_PX, betHasPassed, pickActive } from './stickyBar';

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

describe('betHasPassed', () => {
  it('the bar only sticks once the price block is above its top edge', () => {
    // Bar zone starts at 700 px from the top of the viewport.
    expect(betHasPassed(760, 700)).toBe(false); // price still under where the bar would sit
    expect(betHasPassed(700, 700)).toBe(true);
    expect(betHasPassed(-40, 700)).toBe(true); // scrolled past the top of the screen
  });
});
