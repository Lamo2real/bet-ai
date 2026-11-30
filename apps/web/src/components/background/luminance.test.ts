import { describe, expect, it } from 'vitest';
import { autoDimFor, effectiveDim, isAutoAdjusted, measurePicture } from './luminance';

function solid(r: number, g: number, b: number, n = 100): Uint8ClampedArray {
  const d = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) d.set([r, g, b, 255], i * 4);
  return d;
}

describe('measurePicture', () => {
  it('white is 1 and black is 0', () => {
    expect(measurePicture(solid(255, 255, 255))).toEqual({ mean: expect.closeTo(1, 6), p95: 1 });
    expect(measurePicture(solid(0, 0, 0))).toEqual({ mean: 0, p95: 0 });
  });
  it('sees the bright spots of a mostly dark picture in the 95th percentile', () => {
    const d = new Uint8ClampedArray(100 * 4);
    for (let i = 0; i < 100; i++) d.set(i < 90 ? [10, 10, 10, 255] : [255, 255, 255, 255], i * 4);
    const s = measurePicture(d);
    expect(s.mean).toBeCloseTo(0.139, 2);
    expect(s.p95).toBe(1);
  });
  it('an empty picture is black', () => {
    expect(measurePicture(new Uint8ClampedArray(0))).toEqual({ mean: 0, p95: 0 });
  });
});

describe('autoDimFor', () => {
  it('leaves dark pictures alone', () => {
    expect(autoDimFor({ mean: 0.1, p95: 0.3 })).toBe(0);
  });
  it('darkens a near-white picture as much as allowed', () => {
    expect(autoDimFor({ mean: 0.97, p95: 1 })).toBe(70);
    expect(autoDimFor({ mean: 1, p95: 1 })).toBe(70);
  });
  it('darkens a bright sky photo a lot, a mid-grey picture a bit', () => {
    expect(autoDimFor({ mean: 0.75, p95: 0.95 })).toBe(60);
    expect(autoDimFor({ mean: 0.45, p95: 0.6 })).toBeGreaterThanOrEqual(30);
  });
  it('never goes above 80 and moves in steps of 5', () => {
    for (let m = 0; m <= 1; m += 0.07) {
      const v = autoDimFor({ mean: m, p95: Math.min(1, m + 0.2) });
      expect(v).toBeLessThanOrEqual(80);
      expect(v % 5).toBe(0);
    }
  });
});

describe('effectiveDim', () => {
  it('raises the setting for a bright picture', () => {
    expect(effectiveDim(30, 70, false)).toBe(70);
    expect(isAutoAdjusted(30, 70, false)).toBe(true);
  });
  it('keeps the persons own setting when they override or it is already enough', () => {
    expect(effectiveDim(30, 70, true)).toBe(30);
    expect(effectiveDim(80, 70, false)).toBe(80);
    expect(isAutoAdjusted(30, 70, true)).toBe(false);
    expect(isAutoAdjusted(80, 70, false)).toBe(false);
  });
  it('is the plain setting for built-in backgrounds (no measurement)', () => {
    expect(effectiveDim(30, null, false)).toBe(30);
  });
});
