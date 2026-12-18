import { DESKTOP_QUERY, PHONE_QUERY } from './breakpoints';
import { useMediaQuery } from './useMediaQuery';

/** Navigation layout per screen width: see ./breakpoints. */
export type ViewportClass = 'phone' | 'tablet' | 'desktop';

export { DESKTOP_QUERY, PHONE_QUERY };

export function useViewport(): ViewportClass {
  const phone = useMediaQuery(PHONE_QUERY);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  if (phone) return 'phone';
  if (desktop) return 'desktop';
  return 'tablet';
}
