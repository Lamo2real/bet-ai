/**
 * Only one pick card at a time may show its ACCEPT BET and DON'T BET bar stuck to the bottom of a phone.
 * That card is the one with the most of itself on screen. Without this, when one card ends and the next
 * begins, two bars are visible and the next card's bar floats over its own header.
 *
 * Cards register what they can see; the biggest visible part wins. The bar itself is `position: sticky`
 * inside its own card (recommendation.css), so it can never leave that card.
 */
import { useEffect, useSyncExternalStore, type RefObject } from 'react';

/** A card must show at least this many pixels before its bar may stick. */
export const MIN_VISIBLE_PX = 160;

const visible = new Map<string, number>();
const listeners = new Set<() => void>();
let active: string | null = null;

/** The id with the biggest visible height, or null. Ties keep the first one registered. Pure, for tests. */
export function pickActive(heights: ReadonlyMap<string, number>, minPx = MIN_VISIBLE_PX): string | null {
  let best: string | null = null;
  let bestPx = minPx - 1;
  for (const [id, px] of heights) {
    if (px > bestPx) {
      best = id;
      bestPx = px;
    }
  }
  return best;
}

function update() {
  const next = pickActive(visible);
  if (next === active) return;
  active = next;
  listeners.forEach((l) => l());
}

export function reportVisible(id: string, px: number): void {
  if (px <= 0) visible.delete(id);
  else visible.set(id, px);
  update();
}

export function forgetCard(id: string): void {
  visible.delete(id);
  update();
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

const THRESHOLDS = Array.from({ length: 41 }, (_, i) => i / 40);

/**
 * True while this card is the one whose bar should stick. Browsers without IntersectionObserver
 * (and tests) always say true: every bar sticks, which is the old behaviour.
 */
export function useStickyBarActive(ref: RefObject<HTMLElement | null>, id: string, enabled = true): boolean {
  const supported = typeof IntersectionObserver !== 'undefined';
  const activeId = useSyncExternalStore(
    subscribe,
    () => active,
    () => null,
  );

  useEffect(() => {
    const el = ref.current;
    if (!el || !supported || !enabled) return;
    const io = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        if (last) reportVisible(id, last.isIntersecting ? last.intersectionRect.height : 0);
      },
      { threshold: THRESHOLDS },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      forgetCard(id);
    };
  }, [ref, id, supported, enabled]);

  return !supported || activeId === id;
}
