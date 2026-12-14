import type { BackgroundPreset } from '../../api/types';

export type Backdrop = 'calm' | 'busy';

/**
 * How busy the backdrop behind bare text is, from what is really on screen. Only the calm default
 * ("Night lines", key STRIPES) lets text sit straight on it. Every other preset, a chosen colour (it
 * may be light) and every custom picture (whatever its brightness, see luminance.ts for the darkening)
 * is busy, which turns on the full-width plate band under that text (design system 4.4). A custom
 * picture that is not on this device shows the default, so that is calm.
 */
export function backdropBusyness(background: BackgroundPreset, opts: { customMissing?: boolean } = {}): Backdrop {
  if (background === 'STRIPES') return 'calm';
  if (background === 'CUSTOM' && opts.customMissing) return 'calm';
  return 'busy';
}
