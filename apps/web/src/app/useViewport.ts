import { useMediaQuery } from './useMediaQuery';

/**
 * Navigation layout per screen width:
 * - phone   (< 768 px, or a touch screen under 500 px tall, so phone landscape): bottom tab bar
 * - tablet  (768 to 1179 px): compact rail
 * - desktop (>= 1180 px): full sidebar
 */
export type ViewportClass = 'phone' | 'tablet' | 'desktop';

export const PHONE_QUERY = '(max-width: 767.98px), (max-height: 499.98px) and (pointer: coarse)';
export const DESKTOP_QUERY = '(min-width: 1180px)';

export function useViewport(): ViewportClass {
  const phone = useMediaQuery(PHONE_QUERY);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  if (phone) return 'phone';
  if (desktop) return 'desktop';
  return 'tablet';
}
