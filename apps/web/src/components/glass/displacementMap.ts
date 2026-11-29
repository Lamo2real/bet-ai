/**
 * Canvas side of the lens: turns the pure displacement data into a PNG data URL
 * for <feImage>. Results are cached by (quantized) size, radius and bezel, so
 * many cards of the same size share one map.
 */
import { buildDisplacementData, type LensParams } from './displacement';

/** Above this long edge the map is built smaller and stretched by feImage (it is smooth, so this is invisible). */
const MAX_MAP_EDGE = 640;
const MAX_CACHE = 48;

const cache = new Map<string, string>();

export function mapCacheKey(p: LensParams): string {
  return `${Math.round(p.width)}x${Math.round(p.height)}r${Math.round(p.radius)}b${Math.round(p.bezel)}`;
}

export function getDisplacementMapUrl(p: LensParams): string | null {
  const key = mapCacheKey(p);
  const hit = cache.get(key);
  if (hit) {
    // refresh LRU position
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  if (typeof document === 'undefined') return null;

  const longEdge = Math.max(p.width, p.height);
  const k = longEdge > MAX_MAP_EDGE ? MAX_MAP_EDGE / longEdge : 1;
  const scaled: LensParams = {
    width: p.width * k,
    height: p.height * k,
    radius: p.radius * k,
    bezel: p.bezel * k,
  };

  let ctx: CanvasRenderingContext2D | null = null;
  const canvas = document.createElement('canvas');
  try {
    ctx = canvas.getContext('2d');
  } catch {
    ctx = null;
  }
  if (!ctx) return null;

  const { data, width, height } = buildDisplacementData(scaled);
  canvas.width = width;
  canvas.height = height;
  const image = ctx.createImageData(width, height);
  image.data.set(data);
  ctx.putImageData(image, 0, 0);

  let url: string;
  try {
    url = canvas.toDataURL('image/png');
  } catch {
    return null;
  }

  cache.set(key, url);
  if (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return url;
}
