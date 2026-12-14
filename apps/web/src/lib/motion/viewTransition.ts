import { getMotionPreference } from './preference';

interface ViewTransitionLike {
  finished: Promise<void>;
}
type StartViewTransition = (cb: () => void | Promise<void>) => ViewTransitionLike;

/**
 * Run `fn` inside document.startViewTransition when the browser has it and motion is not reduced.
 * Otherwise run it directly (an instant cut). Always resolves after the DOM update.
 */
export function startViewTransition(fn: () => void | Promise<void>): Promise<void> {
  const doc = typeof document === 'undefined' ? undefined : (document as Document & { startViewTransition?: StartViewTransition });
  if (!doc?.startViewTransition || getMotionPreference() === 'reduced') {
    return Promise.resolve(fn());
  }
  try {
    const vt = doc.startViewTransition.call(doc, fn);
    return vt.finished.catch(() => undefined);
  } catch {
    return Promise.resolve(fn());
  }
}
