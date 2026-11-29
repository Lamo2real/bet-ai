/**
 * The user's own background image. Stored only on this device, in IndexedDB
 * (key "bg-custom"), never uploaded.
 */
import { del, get, set } from 'idb-keyval';

export const CUSTOM_BG_KEY = 'bg-custom';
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
