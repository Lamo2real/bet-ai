import { describe, expect, it } from 'vitest';
import {
  buildDisplacementData,
  displacementAt,
  encodeComponent,
  lensProfile,
  quantizeSize,
  roundedRectNormal,
  roundedRectSdf,
  type LensParams,
} from './displacement';
import { isChromium, resolveGlassMode } from './support';

const P: LensParams = { width: 200, height: 100, radius: 20, bezel: 16 };

describe('roundedRectSdf', () => {
  it('is negative inside, zero on the edge, positive outside', () => {
    expect(roundedRectSdf(100, 50, 200, 100, 20)).toBeLessThan(0);
    expect(roundedRectSdf(0, 50, 200, 100, 20)).toBeCloseTo(0, 6);
    expect(roundedRectSdf(-5, 50, 200, 100, 20)).toBeCloseTo(5, 6);
  });

  it('cuts the corners with the radius', () => {
    // The exact corner point is outside a rounded rectangle.
    expect(roundedRectSdf(0, 0, 200, 100, 20)).toBeGreaterThan(0);
    // Corner centre is radius away from the edge.
    expect(roundedRectSdf(20, 20, 200, 100, 20)).toBeCloseTo(-20, 6);
  });

  it('clamps an oversized radius to a pill', () => {
    expect(roundedRectSdf(50, 50, 200, 100, 999)).toBeCloseTo(-50, 6);
  });
});

describe('roundedRectNormal', () => {
  it('points outward on each side', () => {
    expect(roundedRectNormal(2, 50, 200, 100, 20)).toEqual({ x: -1, y: 0 });
    expect(roundedRectNormal(198, 50, 200, 100, 20)).toEqual({ x: 1, y: 0 });
    expect(roundedRectNormal(100, 2, 200, 100, 20)).toEqual({ x: 0, y: -1 });
    expect(roundedRectNormal(100, 98, 200, 100, 20)).toEqual({ x: 0, y: 1 });
  });

  it('is diagonal and unit length in a corner', () => {
    const n = roundedRectNormal(5, 5, 200, 100, 20);
    expect(n.x).toBeLessThan(0);
    expect(n.y).toBeLessThan(0);
    expect(Math.hypot(n.x, n.y)).toBeCloseTo(1, 6);
    expect(n.x).toBeCloseTo(n.y, 6);
  });
});

describe('lensProfile', () => {
  it('is strongest at the rim and zero in the flat centre', () => {
    expect(lensProfile(0)).toBe(1);
    expect(lensProfile(1)).toBe(0);
  });

  it('falls monotonically and is convex (steep near the rim)', () => {
    let prev = Infinity;
    for (let t = 0; t <= 1.0001; t += 0.1) {
      const v = lensProfile(t);
      expect(v).toBeLessThanOrEqual(prev);
      prev = v;
    }
    // Most of the bend happens in the outer part of the bezel.
    expect(lensProfile(0.25)).toBeLessThan(0.5);
  });

  it('clamps out of range input', () => {
    expect(lensProfile(-1)).toBe(1);
    expect(lensProfile(2)).toBe(0);
  });
});

describe('displacementAt', () => {
  it('does nothing in the flat centre and outside the shape', () => {
    expect(displacementAt(100, 50, P)).toEqual({ x: 0, y: 0 });
    expect(displacementAt(0.2, 0.2, P)).toEqual({ x: 0, y: 0 });
  });

  it('pulls inward along the edge normal inside the bezel', () => {
    const left = displacementAt(1, 50, P);
    expect(left.x).toBeGreaterThan(0.5);
    expect(left.y).toBeCloseTo(0, 6);
    const right = displacementAt(199, 50, P);
    expect(right.x).toBeLessThan(-0.5);
    const top = displacementAt(100, 1, P);
    expect(top.y).toBeGreaterThan(0.5);
    expect(top.x).toBeCloseTo(0, 6);
  });

  it('weakens with depth into the bezel', () => {
    const a = displacementAt(1, 50, P).x;
    const b = displacementAt(6, 50, P).x;
    const c = displacementAt(14, 50, P).x;
    expect(a).toBeGreaterThan(b);
    expect(b).toBeGreaterThan(c);
    expect(displacementAt(17, 50, P).x).toBe(0);
  });

  it('is mirror symmetric', () => {
    const l = displacementAt(4, 30, P);
    const r = displacementAt(196, 30, P);
    expect(l.x).toBeCloseTo(-r.x, 6);
    expect(l.y).toBeCloseTo(r.y, 6);
  });
});

describe('encoding and map data', () => {
  it('encodes -1..1 around 128', () => {
    expect(encodeComponent(0)).toBe(128);
    expect(encodeComponent(1)).toBe(255);
    expect(encodeComponent(-1)).toBe(1);
    expect(encodeComponent(5)).toBe(255);
  });

  it('builds RGBA bytes: neutral centre, R pushes right on the left edge, G down on the top edge', () => {
    const { data, width, height } = buildDisplacementData(P);
    expect(width).toBe(200);
    expect(height).toBe(100);
    expect(data.length).toBe(200 * 100 * 4);
    const px = (x: number, y: number) => {
      const i = (y * width + x) * 4;
      return [data[i], data[i + 1], data[i + 2], data[i + 3]];
    };
    expect(px(100, 50)).toEqual([128, 128, 128, 255]);
    const [lr, lg] = px(0, 50);
    expect(lr).toBeGreaterThan(200);
    expect(lg).toBe(128);
    const [tr, tg] = px(100, 0);
    expect(tr).toBe(128);
    expect(tg).toBeGreaterThan(200);
    const [rr] = px(199, 50);
    expect(rr).toBeLessThan(56);
  });

  it('quantizes sizes so the cache is reused', () => {
    expect(quantizeSize(301)).toBe(300);
    expect(quantizeSize(303)).toBe(304);
    expect(quantizeSize(1)).toBe(4);
    expect(quantizeSize(101, 2)).toBe(102);
  });
});

describe('browser support and glass mode', () => {
  it('detects Chromium and rejects Firefox and Safari', () => {
    expect(isChromium({ userAgent: 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36' })).toBe(true);
    expect(isChromium({ userAgent: 'x', userAgentData: { brands: [{ brand: 'Chromium', version: '131' }] } })).toBe(true);
    expect(isChromium({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; rv:133.0) Gecko/20100101 Firefox/133.0' })).toBe(false);
    expect(isChromium({ userAgent: 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15' })).toBe(false);
    expect(isChromium({ userAgent: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 CriOS/131.0 Mobile/15E148 Safari/604.1' })).toBe(false);
  });

  it('resolves the effective mode', () => {
    const ok = { reducedTransparency: false, svgBackdrop: true };
    expect(resolveGlassMode('FULL', ok)).toBe('full');
    expect(resolveGlassMode('LITE', ok)).toBe('lite');
    expect(resolveGlassMode('OFF', ok)).toBe('off');
    expect(resolveGlassMode('FULL', { reducedTransparency: true, svgBackdrop: true })).toBe('lite');
    expect(resolveGlassMode('FULL', { reducedTransparency: false, svgBackdrop: false })).toBe('lite');
    expect(resolveGlassMode('OFF', { reducedTransparency: true, svgBackdrop: false })).toBe('off');
  });
});
