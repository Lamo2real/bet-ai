/**
 * The user's own background image. Stored only on this device, in IndexedDB
 * (key "bg-custom"), never uploaded.
 */
import { del, get, set } from 'idb-keyval';
import { measurePicture, type PictureStats } from './luminance';

export const CUSTOM_BG_KEY = 'bg-custom';
/** How bright the saved picture is (mean and 95th percentile), measured when it was saved. */
export const CUSTOM_BG_STATS_KEY = 'bg-custom-stats';
const SAMPLE_EDGE = 96;
export const CUSTOM_BG_EVENT = 'bet-ai:custom-background-changed';
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
export const MAX_EDGE_PX = 3840;

export class BackgroundImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackgroundImageError';
  }
}

/** Pure validation, exported for tests. Returns a plain-language problem or null. */
export function validateBackgroundFile(file: { type: string; size: number }): string | null {
  if (!file.type || !file.type.startsWith('image/')) {
    return 'That file is not a picture. Choose a JPG, PNG or WebP image.';
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return 'That picture is too big. Choose one smaller than 15 MB.';
  }
  return null;
}

/** Target size that keeps the aspect ratio and fits MAX_EDGE_PX on the long edge. */
export function fitWithin(width: number, height: number, maxEdge = MAX_EDGE_PX): { width: number; height: number } {
  const long = Math.max(width, height);
  if (long <= maxEdge) return { width, height };
  const k = maxEdge / long;
  return { width: Math.round(width * k), height: Math.round(height * k) };
}

interface Decoded {
  source: CanvasImageSource;
  width: number;
  height: number;
  close?: () => void;
}

async function decode(file: Blob): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(file);
    return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return { source: img, width: img.naturalWidth, height: img.naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Downsample to about 96 px and measure how bright the picture is. Null when the browser has no canvas. */
function measureSource(source: CanvasImageSource, width: number, height: number): PictureStats | null {
  try {
    const k = SAMPLE_EDGE / Math.max(width, height, 1);
    const w = Math.max(1, Math.round(width * Math.min(1, k)));
    const h = Math.max(1, Math.round(height * Math.min(1, k)));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, w, h);
    return measurePicture(ctx.getImageData(0, 0, w, h).data);
  } catch {
    return null;
  }
}

/** Brightness of a stored picture (older pictures were saved before this was measured). */
export async function measureBlob(blob: Blob): Promise<PictureStats | null> {
  let decoded: Decoded | null = null;
  try {
    decoded = await decode(blob);
    return measureSource(decoded.source, decoded.width, decoded.height);
  } catch {
    return null;
  } finally {
    decoded?.close?.();
  }
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/**
 * Validate, downscale (max 3840 px long edge) and store the picture.
 * Throws BackgroundImageError with a plain message when something is wrong.
 */
export async function saveCustomBackground(file: File): Promise<{ width: number; height: number }> {
  const problem = validateBackgroundFile(file);
  if (problem) throw new BackgroundImageError(problem);

  let decoded: Decoded;
  try {
    decoded = await decode(file);
  } catch {
    throw new BackgroundImageError("We couldn't open that picture. Try a different file.");
  }

  const target = fitWithin(decoded.width, decoded.height);
  const stats = measureSource(decoded.source, decoded.width, decoded.height);
  let blob: Blob = file;
  try {
    if (target.width !== decoded.width || target.height !== decoded.height) {
      const canvas = document.createElement('canvas');
      canvas.width = target.width;
      canvas.height = target.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new BackgroundImageError("Your browser couldn't resize that picture. Try a smaller one.");
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(decoded.source, 0, 0, target.width, target.height);
      blob = (await toBlob(canvas, 'image/webp', 0.9)) ?? (await toBlob(canvas, 'image/jpeg', 0.9)) ?? file;
    }
  } finally {
    decoded.close?.();
  }

  try {
    await set(CUSTOM_BG_KEY, blob);
    if (stats) await set(CUSTOM_BG_STATS_KEY, stats);
    else await del(CUSTOM_BG_STATS_KEY);
  } catch {
    throw new BackgroundImageError(
      "We couldn't save the picture on this device. Your browser storage may be full or turned off.",
    );
  }
  window.dispatchEvent(new Event(CUSTOM_BG_EVENT));
  return target;
}

export async function clearCustomBackground(): Promise<void> {
  try {
    await del(CUSTOM_BG_KEY);
    await del(CUSTOM_BG_STATS_KEY);
  } finally {
    window.dispatchEvent(new Event(CUSTOM_BG_EVENT));
  }
}

export async function loadCustomBackground(): Promise<Blob | null> {
  try {
    const value = await get<Blob>(CUSTOM_BG_KEY);
    return value instanceof Blob ? value : null;
  } catch {
    return null;
  }
}

/** The saved picture's brightness: read from storage, or measured now for a picture saved by an older version. */
export async function loadCustomStats(blob: Blob): Promise<PictureStats | null> {
  try {
    const saved = await get<PictureStats>(CUSTOM_BG_STATS_KEY);
    if (saved && typeof saved.mean === 'number' && typeof saved.p95 === 'number') return saved;
  } catch {
    /* measure it below */
  }
  const measured = await measureBlob(blob);
  if (measured) {
    try {
      await set(CUSTOM_BG_STATS_KEY, measured);
    } catch {
      /* fine: it is measured again next time */
    }
  }
  return measured;
}
