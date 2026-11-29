/**
 * Browser capability checks for the liquid glass effect.
 *
 * `backdrop-filter: url(#svg-filter)` only renders in Chromium based browsers
 * (Chrome, Edge, Opera, Brave, Arc, Samsung Internet). Safari and Firefox parse
 * it but ignore the url() part, so we must not rely on CSS.supports().
 */

interface UADataBrand {
  brand: string;
  version: string;
}
interface NavigatorLike {
  userAgent: string;
  userAgentData?: { brands?: UADataBrand[] };
}

export function isChromium(nav: NavigatorLike | undefined = typeof navigator === 'undefined' ? undefined : navigator): boolean {
  if (!nav) return false;
  const brands = nav.userAgentData?.brands;
  if (brands && brands.some((b) => /Chromium|Google Chrome|Microsoft Edge/i.test(b.brand))) return true;
  const ua = nav.userAgent || '';
  if (/Firefox\/|FxiOS\//.test(ua)) return false;
  // iOS browsers are all WebKit underneath (CriOS, EdgiOS) and do not match "Chrome/".
  return /Chrome\//.test(ua);
}

export type GlassSetting = 'FULL' | 'LITE' | 'OFF';
export type GlassMode = 'full' | 'lite' | 'off';

/**
 * Decide what the glass actually renders as.
 * - OFF: solid translucent panel.
 * - LITE: blur + saturate only.
 * - FULL: refraction, but only in Chromium and only when the user has not asked
 *   the OS for reduced transparency (that forces LITE).
 */
export function resolveGlassMode(
  setting: GlassSetting,
  env: { reducedTransparency: boolean; svgBackdrop: boolean },
): GlassMode {
  if (setting === 'OFF') return 'off';
  if (setting === 'LITE') return 'lite';
  if (env.reducedTransparency || !env.svgBackdrop) return 'lite';
  return 'full';
}
