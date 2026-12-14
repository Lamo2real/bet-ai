/**
 * Only one pick card at a time may show its ACCEPT BET and DON'T BET bar stuck to the bottom of a phone.
 * That card is the one with the most of itself on screen. Without this, when one card ends and the next
 * begins, two bars are visible and the next card's bar floats over its own header.
 *
 * Cards register what they can see; the biggest visible part wins. A second observer keeps the bar in
 * its place until the card's price block has scrolled up past the bar, so it never covers the price. The bar itself is `position: sticky`
 * inside its own card (recommendation.css), so it can never leave that card.
 */
import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import { installScrollingFlag, isScrolling, subscribeScrolling } from '../../../lib/motion/useScrollingFlag';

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

/**
 * The hero card (the list's one in-view refraction). It follows `active`, but only while the page is at
 * rest: handing the glass layers from card to card during a scroll cost a frame on every handover
 * (p95 16.8 ms to 33 ms at 390 x 844, 4x CPU throttle).
 */
let hero: string | null = null;
const heroListeners = new Set<() => void>();

function settleHero() {
  if (isScrolling() || hero === active) return;
  hero = active;
  heroListeners.forEach((l) => l());
}

function update() {
  const next = pickActive(visible);
  if (next === active) return;
  active = next;
  listeners.forEach((l) => l());
  settleHero();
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
 * True once the price block has moved up past the top edge of where the stuck bar would sit, so a
 * stuck bar can never cover the odds, the price scale or the stake. Pure, for tests.
 */
export function betHasPassed(betBottom: number, barTop: number): boolean {
  return betBottom <= barTop;
}

/** Height of the bar's zone at the bottom of the viewport (its inset plus its own height), in px. */
function barZone(bar: HTMLElement): number {
  const cs = getComputedStyle(bar);
  const inset = parseFloat(cs.insetBlockEnd || cs.bottom);
  return Math.max(0, (Number.isFinite(inset) ? inset : 96) + bar.offsetHeight);
}

/**
 * Second observer: watches the card's price block (.rec-card__bet) against a root shrunk by the bar's
 * zone. While the block's bottom is below the bar's top edge the bar stays in its place in the card.
 */
function useBetPassed(betRef: RefObject<HTMLElement | null> | undefined, barRef: RefObject<HTMLElement | null> | undefined, enabled: boolean): boolean {
  const supported = typeof IntersectionObserver !== 'undefined';
  const [passed, setPassed] = useState(false);
  useEffect(() => {
    const bet = betRef?.current;
    const bar = barRef?.current;
    if (!bet || !bar || !supported || !enabled) return;
    const zone = barZone(bar);
    const io = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        if (!last?.rootBounds) return;
        setPassed(betHasPassed(last.boundingClientRect.bottom, last.rootBounds.bottom));
      },
      { threshold: [0, 1], rootMargin: `0px 0px -${Math.round(zone)}px 0px` },
    );
    io.observe(bet);
    return () => io.disconnect();
  }, [betRef, barRef, supported, enabled]);
  // Without a price block to watch (or without IntersectionObserver) the old rule applies.
  return !supported || !betRef || !barRef ? true : passed;
}

/**
 * True while this card is the one whose bar should stick. Browsers without IntersectionObserver
 * (and tests) always say true: every bar sticks, which is the old behaviour.
 */
/**
 * True while this card is the hero: the most visible one on screen (the same card whose bar may stick),
 * as of the last moment the page was at rest. The pick list gives its single in-view refraction to this
 * card, so the hero follows the reader instead of staying on the first card in the list. Without
 * IntersectionObserver, `fallback` is returned.
 */
export function useMostVisibleCard(id: string, fallback: boolean): boolean {
  const supported = typeof IntersectionObserver !== 'undefined';
  useEffect(() => {
    if (!supported) return;
    const uninstall = installScrollingFlag();
    const unsubscribe = subscribeScrolling(settleHero);
    return () => {
      unsubscribe();
      uninstall();
    };
  }, [supported]);
  // A boolean snapshot, so a handover re-renders only the two cards involved.
  const isHero = useSyncExternalStore(
    subscribeHero,
    () => hero === id,
    () => false,
  );
  return supported ? isHero : fallback;
}

const subscribeHero = (cb: () => void) => {
  heroListeners.add(cb);
  return () => heroListeners.delete(cb);
};

export function useStickyBarActive(
  ref: RefObject<HTMLElement | null>,
  id: string,
  enabled = true,
  betRef?: RefObject<HTMLElement | null>,
  barRef?: RefObject<HTMLElement | null>,
): boolean {
  const passed = useBetPassed(betRef, barRef, enabled);
  const supported = typeof IntersectionObserver !== 'undefined';
  // A boolean snapshot: when the active card changes only the two cards involved re-render, not the
  // whole list (that cost about 200 ms per change at 4x CPU throttle on a phone).
  const isActive = useSyncExternalStore(
    subscribe,
    () => active === id,
    () => false,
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

  return (!supported || isActive) && passed;
}
