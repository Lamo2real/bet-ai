import { useMotionPreference } from '../lib/motion/preference';

/** True when the browser has document.startViewTransition (Chromium 111+, Safari 18+). */
export function supportsViewTransitions(): boolean {
  return typeof document !== 'undefined' && typeof (document as Document & { startViewTransition?: unknown }).startViewTransition === 'function';
}

/**
 * The `viewTransition` flag for NavLink and Link. It follows the same rule as the foundation helper
 * (lib/motion/viewTransition.ts): a view transition only when the browser has the API and motion is
 * not reduced. Otherwise the route change is an instant cut.
 */
export function useRouteTransition(): boolean {
  const motion = useMotionPreference();
  return motion === 'full' && supportsViewTransitions();
}
