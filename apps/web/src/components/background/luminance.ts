/**
 * How bright a custom picture is, and how much darkening it needs so text stays readable.
 * Pure functions (no canvas here) so they are easy to test.
 */

export interface PictureStats {
  /** Average brightness, 0 (black) to 1 (white). */
  mean: number;
  /** The brightness that 95 out of 100 pixels are below. Shows the bright spots. */
  p95: number;
}

/** Brightness of one pixel as a person sees it, 0 to 1 (Rec. 709 weights on the sRGB values). */
export function pixelBrightness(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/** Average and 95th percentile brightness of RGBA pixel data. Fully transparent pixels count as black. */
export function measurePicture(rgba: ArrayLike<number>): PictureStats {
  const count = Math.floor(rgba.length / 4);
  if (count === 0) return { mean: 0, p95: 0 };
  const buckets = new Uint32Array(256);
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const a = (rgba[i * 4 + 3] ?? 255) / 255;
    const v = pixelBrightness(rgba[i * 4]! * a, rgba[i * 4 + 1]! * a, rgba[i * 4 + 2]! * a);
    sum += v;
    buckets[Math.min(255, Math.round(v * 255))]!++;
  }
  const target = Math.ceil(count * 0.95);
  let seen = 0;
  let p95 = 1;
  for (let i = 0; i < 256; i++) {
    seen += buckets[i]!;
    if (seen >= target) {
      p95 = i / 255;
      break;
    }
  }
  return { mean: sum / count, p95 };
}

/** The darkest a picture may look after darkening, as brightness: bright spots and the average. */
const TARGET_P95 = 0.42;
const TARGET_MEAN = 0.3;
export const MAX_DIM = 80;

/**
 * The darkening (0 to 80, in steps of 5) that brings a bright picture down to a calm level.
 * Dark pictures get 0: the person's own setting is enough for them.
 */
export function autoDimFor(stats: PictureStats): number {
  const needP95 = stats.p95 > TARGET_P95 ? 1 - TARGET_P95 / stats.p95 : 0;
  const needMean = stats.mean > TARGET_MEAN ? 1 - TARGET_MEAN / stats.mean : 0;
  const pct = Math.max(needP95, needMean) * 100;
  return Math.min(MAX_DIM, Math.max(0, Math.ceil(pct / 5 - 1e-9) * 5));
}

/** The darkening the app really uses: the person's setting, raised for a bright picture unless they overrode it. */
export function effectiveDim(userDim: number, auto: number | null, override: boolean): number {
  const user = Math.max(0, Math.min(MAX_DIM, userDim));
  if (override || auto === null) return user;
  return Math.max(user, auto);
}

/** True when the automatic darkening is raising the person's own setting. */
export function isAutoAdjusted(userDim: number, auto: number | null, override: boolean): boolean {
  return !override && auto !== null && auto > Math.max(0, Math.min(MAX_DIM, userDim));
}
