/**
 * The user's own colours for the background: one colour, or a blend of two or three.
 * Saved on this device only (localStorage), like the custom picture.
 */
import { useEffect, useState } from 'react';
import { autoDimFor, pixelBrightness, type PictureStats } from './luminance';

export const COLOR_BG_KEY = 'bet-ai:bg-colors';
export const COLOR_BG_EVENT = 'bet-ai:bg-colors-changed';

export interface ColorBackground {
  /** One to three colours as #rrggbb. One colour is a flat fill, more are blended. */
  colors: string[];
  /** Direction of the blend in degrees (0 = bottom to top, 90 = left to right, 180 = top to bottom). */
  angle: number;
}

export const DEFAULT_COLOR_BACKGROUND: ColorBackground = { colors: ['#1b2a6b', '#6b2a8f'], angle: 160 };

/** Colour combinations to start from. */
export const COLOR_PALETTES: ReadonlyArray<{ name: string; value: ColorBackground }> = [
  { name: 'Midnight', value: { colors: ['#0b1026'], angle: 160 } },
  { name: 'Ocean', value: { colors: ['#0f2a5c', '#0e7490'], angle: 160 } },
  { name: 'Sunset', value: { colors: ['#4c1d95', '#be185d', '#ea580c'], angle: 160 } },
  { name: 'Forest', value: { colors: ['#0b2b1d', '#166534'], angle: 160 } },
  { name: 'Ember', value: { colors: ['#3b0a0a', '#9a3412'], angle: 160 } },
  { name: 'Graphite', value: { colors: ['#111418', '#3b4452'], angle: 160 } },
];

const HEX = /^#[0-9a-f]{6}$/i;

export function isHexColor(v: unknown): v is string {
  return typeof v === 'string' && HEX.test(v);
}

/** Accepts anything from storage and returns a safe value, or the default. */
export function normalizeColorBackground(raw: unknown): ColorBackground {
  const r = raw as Partial<ColorBackground> | null;
  const colors = Array.isArray(r?.colors) ? r.colors.filter(isHexColor).slice(0, 3).map((c) => c.toLowerCase()) : [];
  if (colors.length === 0) return DEFAULT_COLOR_BACKGROUND;
  const angle = typeof r?.angle === 'number' && Number.isFinite(r.angle) ? ((Math.round(r.angle) % 360) + 360) % 360 : 160;
  return { colors, angle };
}

export function colorCss(c: ColorBackground): string {
  const [first] = c.colors;
  if (c.colors.length === 1 && first) return first;
  return `linear-gradient(${c.angle}deg, ${c.colors.join(', ')})`;
}

export function colorStats(c: ColorBackground): PictureStats {
  const values = c.colors.map((hex) => {
    const n = parseInt(hex.slice(1), 16);
    return pixelBrightness((n >> 16) & 255, (n >> 8) & 255, n & 255);
  });
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return { mean, p95: Math.max(...values) };
}

/** The darkening bright colours need so text stays readable (0 for dark colours). */
export function colorAutoDim(c: ColorBackground): number {
  return autoDimFor(colorStats(c));
}

export function loadColorBackground(): ColorBackground {
  try {
    const raw = localStorage.getItem(COLOR_BG_KEY);
    return raw ? normalizeColorBackground(JSON.parse(raw)) : DEFAULT_COLOR_BACKGROUND;
  } catch {
    return DEFAULT_COLOR_BACKGROUND;
  }
}

let memory: ColorBackground | null = null;

export function saveColorBackground(c: ColorBackground): void {
  const safe = normalizeColorBackground(c);
  memory = safe;
  try {
    localStorage.setItem(COLOR_BG_KEY, JSON.stringify(safe));
  } catch {
    /* storage blocked: the colours last until the page closes */
  }
  window.dispatchEvent(new Event(COLOR_BG_EVENT));
}

export function clearColorBackground(): void {
  memory = null;
  try {
    localStorage.removeItem(COLOR_BG_KEY);
  } catch {
    /* nothing to remove */
  }
  window.dispatchEvent(new Event(COLOR_BG_EVENT));
}

/** The saved colours (or the default). Updates when they are changed here or in another tab. */
export function useColorBackground(): ColorBackground {
  const [value, setValue] = useState<ColorBackground>(() => memory ?? loadColorBackground());
  useEffect(() => {
    const sync = () => setValue(memory ?? loadColorBackground());
    window.addEventListener(COLOR_BG_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(COLOR_BG_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return value;
}
