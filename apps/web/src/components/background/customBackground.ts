/**
 * The user's own background image. Stored only on this device, in IndexedDB, never uploaded.
 * Each person has their own picture (keys "bg-custom:<person id>"): on a shared browser nobody else
 * sees it, and it is still there when its owner signs in again.
 */
import { del, get, set, update } from 'idb-keyval';
import { measurePicture, type PictureStats } from './luminance';
import { setChoiceOwner } from './personChoices';

export const CUSTOM_BG_KEY = 'bg-custom';
/** How bright the saved picture is (mean and 95th percentile), measured when it was saved. */
export const CUSTOM_BG_STATS_KEY = 'bg-custom-stats';
const SAMPLE_EDGE = 96;
export const CUSTOM_BG_EVENT = 'bet-ai:custom-background-changed';
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
export const MAX_EDGE_PX = 3840;

/**
 * Who gets the picture saved before pictures had owners: that person's id while it is being moved to
 * them, then true. It is written before anything is copied, so only one person can ever get it.
 */
export const CUSTOM_BG_HANDED_OVER_KEY = 'bg-custom-handed-over';

let owner: string | null = null;
let handOver: Promise<void> = Promise.resolve();

/** Whose picture is shown and changed. Null (signed out, or not known yet) means nobody's. */
export function pictureOwner(): string | null {
  return owner;
}

export function setPictureOwner(id: string | null): void {
  if (id === owner) return;
  owner = id;
  setChoiceOwner(id);
  // At sign-in, not when a picture is first shown: the first person may be using a built-in backdrop.
  if (id) void adoptUnowned(id);
  window.dispatchEvent(new Event(CUSTOM_BG_EVENT));
}

export const pictureKey = (id: string) => `${CUSTOM_BG_KEY}:${id}`;
export const pictureStatsKey = (id: string) => `${CUSTOM_BG_STATS_KEY}:${id}`;

/**
 * A picture saved before pictures had owners goes to the first person who signs in. It is copied to
 * their key before the old one is removed, so it cannot be lost on the way.
 */
function adoptUnowned(id: string): Promise<void> {
  handOver = handOver.then(async () => {
    try {
      // One step in the database, so two tabs cannot both claim it.
      await update<string | true>(CUSTOM_BG_HANDED_OVER_KEY, (claim) => claim ?? id);
      if ((await get(CUSTOM_BG_HANDED_OVER_KEY)) !== id) return;
      const blob = await get<Blob>(CUSTOM_BG_KEY);
      if (blob && !(await get(pictureKey(id)))) {
        const stats = await get<PictureStats>(CUSTOM_BG_STATS_KEY);
        await set(pictureKey(id), blob);
        if (stats) await set(pictureStatsKey(id), stats);
        await del(CUSTOM_BG_KEY);
        await del(CUSTOM_BG_STATS_KEY);
      }
      await set(CUSTOM_BG_HANDED_OVER_KEY, true);
    } catch {
      /* storage trouble: the old picture stays where it is, and the same person tries again later */
    }
  });
  return handOver;
}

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
  // Taken now: shrinking takes a moment, and the picture belongs to whoever chose it.
  const id = owner;
  if (!id) throw new BackgroundImageError("We can't save your picture yet. Try again in a moment.");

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
    await adoptUnowned(id);
    await set(pictureKey(id), blob);
    if (stats) await set(pictureStatsKey(id), stats);
    else await del(pictureStatsKey(id));
  } catch {
    throw new BackgroundImageError(
      "We couldn't save the picture on this device. Your browser storage may be full or turned off.",
    );
  }
  window.dispatchEvent(new Event(CUSTOM_BG_EVENT));
  return target;
}

export async function clearCustomBackground(): Promise<void> {
  const id = owner;
  try {
    if (!id) return;
    await del(pictureKey(id));
    await del(pictureStatsKey(id));
  } finally {
    window.dispatchEvent(new Event(CUSTOM_BG_EVENT));
  }
}

export async function loadCustomBackground(): Promise<Blob | null> {
  const id = owner;
  if (!id) return null;
  try {
    await adoptUnowned(id);
    const value = await get<Blob>(pictureKey(id));
    return value instanceof Blob ? value : null;
  } catch {
    return null;
  }
}

/** The saved picture's brightness: read from storage, or measured now for a picture saved by an older version. */
export async function loadCustomStats(blob: Blob): Promise<PictureStats | null> {
  const id = owner;
  if (!id) return measureBlob(blob);
  try {
    const saved = await get<PictureStats>(pictureStatsKey(id));
    if (saved && typeof saved.mean === 'number' && typeof saved.p95 === 'number') return saved;
  } catch {
    /* measure it below */
  }
  const measured = await measureBlob(blob);
  if (measured) {
    try {
      await set(pictureStatsKey(id), measured);
    } catch {
      /* fine: it is measured again next time */
    }
  }
  return measured;
}
