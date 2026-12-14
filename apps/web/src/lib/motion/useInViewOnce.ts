import { useEffect, useState, type RefObject } from 'react';

/** Ids that already played their first-view animation in this session (tab). */
const seenIds = new Set<string>();

export function hasBeenSeen(id: string): boolean {
  return seenIds.has(id);
}

/** Test helper. */
export function resetSeen(): void {
  seenIds.clear();
}

export interface InViewOnceOptions {
  /** Share of the element that must be visible. Default 0.6. */
  threshold?: number;
  /** Stable id: once seen in this session, later mounts report seen at once (no replay). */
  id?: string;
}

/**
 * True once the element has been at least `threshold` visible. With an id, it stays true for the
 * rest of the session, so a draw-in plays once per element per session. Without IntersectionObserver
 * it is true at once.
 */
export function useInViewOnce(ref: RefObject<Element | null>, { threshold = 0.6, id }: InViewOnceOptions = {}): boolean {
  const [seen, setSeen] = useState(() => (id ? seenIds.has(id) : false) || typeof IntersectionObserver === 'undefined');

  useEffect(() => {
    if (seen) return;
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting && e.intersectionRatio >= threshold)) {
          if (id) seenIds.add(id);
          setSeen(true);
          io.disconnect();
        }
      },
      { threshold },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [seen, ref, threshold, id]);

  return seen;
}
