/**
 * Pure math for the liquid glass edge lens. No DOM, no canvas: unit tested.
 *
 * Model: the glass is a slab with a rounded-rectangle outline. Its top surface
 * is flat in the middle and curves down inside a "bezel" band along the edge,
 * like the rim of a thick lens. Light passing through the curved rim bends,
 * so the backdrop seen there is pulled from further inside the panel. The flat
 * centre does not bend anything.
 *
 * We encode that bend as a displacement map for SVG feDisplacementMap:
 *   R channel = x displacement, G channel = y displacement, 128 = no shift.
 * feDisplacementMap reads   P'(x, y) = P(x + scale * (R/255 - 0.5), y + scale * (G/255 - 0.5)),
 * so a value above 128 samples from the right (R) or below (G).
 */

export interface LensParams {
  /** Element width in map pixels. */
  width: number;
  /** Element height in map pixels. */
  height: number;
  /** Corner radius in map pixels (clamped to half the short side). */
  radius: number;
  /** Width of the curved rim band in map pixels. */
  bezel: number;
}

export interface Vec2 {
  x: number;
  y: number;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Clamp the radius to what a rounded rectangle of this size can hold. */
export function effectiveRadius(width: number, height: number, radius: number): number {
  return clamp(radius, 0, Math.min(width, height) / 2);
}

/**
 * Signed distance from point (x, y) to the outline of a rounded rectangle that
 * spans (0, 0) to (width, height). Negative inside, positive outside, 0 on the edge.
 */
export function roundedRectSdf(x: number, y: number, width: number, height: number, radius: number): number {
  const r = effectiveRadius(width, height, radius);
  const hx = width / 2;
  const hy = height / 2;
  const qx = Math.abs(x - hx) - (hx - r);
  const qy = Math.abs(y - hy) - (hy - r);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return outside + inside - r;
}

/**
 * Outward unit normal of the nearest edge (the gradient of the distance field),
 * computed analytically. In the corner zones it points away from the corner
 * centre, on the straight sides it is axis aligned.
 */
export function roundedRectNormal(x: number, y: number, width: number, height: number, radius: number): Vec2 {
  const r = effectiveRadius(width, height, radius);
  const hx = width / 2;
  const hy = height / 2;
  const px = x - hx;
  const py = y - hy;
  const qx = Math.abs(px) - (hx - r);
  const qy = Math.abs(py) - (hy - r);
  const sx = px < 0 ? -1 : 1;
  const sy = py < 0 ? -1 : 1;
  if (qx > 0 && qy > 0) {
    const len = Math.hypot(qx, qy) || 1;
    return { x: (sx * qx) / len, y: (sy * qy) / len };
  }
  return qx > qy ? { x: sx, y: 0 } : { x: 0, y: sy };
}

/**
 * Convex lens profile. `t` is the depth into the bezel: 0 at the rim, 1 where
 * the flat centre starts. Returns the bend strength 0 to 1.
 *
 * Uses the slope of a quarter-circle surface, eased so it is strongest at the
 * rim and reaches zero with zero slope at the flat centre (no visible seam).
 */
export function lensProfile(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  return 1 - Math.sqrt(1 - u * u);
}

/**
 * Displacement vector at a pixel, each component in -1 to 1.
 * Points inward (against the outward normal): the rim samples the backdrop from
 * deeper inside the panel, which reads as the backdrop wrapping over a thick edge.
 */
export function displacementAt(x: number, y: number, p: LensParams): Vec2 {
  const d = roundedRectSdf(x, y, p.width, p.height, p.radius);
  if (d > 0 || p.bezel <= 0) return { x: 0, y: 0 };
  const depth = -d;
  if (depth >= p.bezel) return { x: 0, y: 0 };
  const m = lensProfile(depth / p.bezel);
  const n = roundedRectNormal(x, y, p.width, p.height, p.radius);
  return { x: -n.x * m, y: -n.y * m };
}

/** Map a -1 to 1 component to a byte around 128. */
export function encodeComponent(v: number): number {
  return clamp(Math.round(128 + clamp(v, -1, 1) * 127), 0, 255);
}

/**
 * Build RGBA bytes for the map. Sampled at pixel centres. B is unused (128),
 * A is opaque. Width and height are rounded to whole pixels, minimum 1.
 */
export function buildDisplacementData(p: LensParams): { data: Uint8ClampedArray; width: number; height: number } {
  const width = Math.max(1, Math.round(p.width));
  const height = Math.max(1, Math.round(p.height));
  const params: LensParams = { ...p, width, height };
  const data = new Uint8ClampedArray(width * height * 4);
  const band = p.bezel + 1;
  for (let y = 0; y < height; y++) {
    const cy = y + 0.5;
    const nearY = cy < band || cy > height - band;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const cx = x + 0.5;
      let r = 128;
      let g = 128;
      if (nearY || cx < band || cx > width - band) {
        const v = displacementAt(cx, cy, params);
        r = encodeComponent(v.x);
        g = encodeComponent(v.y);
      }
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  return { data, width, height };
}

/** Round a measured size so tiny layout changes reuse the cached map. */
export function quantizeSize(px: number, step = 4): number {
  return Math.max(step, Math.round(px / step) * step);
}
