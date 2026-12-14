import { useSyncExternalStore } from 'react';

export type MotionPreference = 'full' | 'reduced';

const QUERY = '(prefers-reduced-motion: reduce)';

/**
 * The motion preference right now. html[data-motion] is the Settings choice ("system", "reduced",
 * "full"); "system" (or no attribute) follows the device. WAAPI code reads this, so it obeys the same
 * rules as the CSS tokens.
 */
export function getMotionPreference(): MotionPreference {
  if (typeof document === 'undefined') return 'full';
  const attr = document.documentElement.dataset.motion;
  if (attr === 'reduced') return 'reduced';
  if (attr === 'full') return 'full';
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia(QUERY).matches ? 'reduced' : 'full';
  }
  return 'full';
}

export function prefersReducedMotion(): boolean {
  return getMotionPreference() === 'reduced';
}

function subscribe(cb: () => void): () => void {
  if (typeof document === 'undefined') return () => undefined;
  const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(cb);
  mo?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
  const mql = typeof window.matchMedia === 'function' ? window.matchMedia(QUERY) : null;
  mql?.addEventListener?.('change', cb);
  return () => {
    mo?.disconnect();
    mql?.removeEventListener?.('change', cb);
  };
}

/** Reactive motion preference: 'full' or 'reduced'. */
export function useMotionPreference(): MotionPreference {
  return useSyncExternalStore(subscribe, getMotionPreference, () => 'full');
}
