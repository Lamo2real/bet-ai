import { describe, expect, it } from 'vitest';
import { colorAutoDim, colorCss, normalizeColorBackground, DEFAULT_COLOR_BACKGROUND } from './colorBackground';

describe('colour background', () => {
  it('one colour is a flat fill, more are blended', () => {
    expect(colorCss({ colors: ['#112233'], angle: 90 })).toBe('#112233');
    expect(colorCss({ colors: ['#112233', '#445566'], angle: 90 })).toBe('linear-gradient(90deg, #112233, #445566)');
  });

  it('rejects bad stored values', () => {
    expect(normalizeColorBackground(null)).toEqual(DEFAULT_COLOR_BACKGROUND);
    expect(normalizeColorBackground({ colors: ['red', 'url(x)'], angle: 5 })).toEqual(DEFAULT_COLOR_BACKGROUND);
    expect(normalizeColorBackground({ colors: ['#AABBCC', '#000000', '#ffffff', '#123456'], angle: -90 })).toEqual({
      colors: ['#aabbcc', '#000000', '#ffffff'],
      angle: 270,
    });
  });

  it('darkens bright colours and leaves dark ones alone', () => {
    expect(colorAutoDim({ colors: ['#0b1026'], angle: 0 })).toBe(0);
    expect(colorAutoDim({ colors: ['#ffffff'], angle: 0 })).toBeGreaterThan(40);
  });
});
