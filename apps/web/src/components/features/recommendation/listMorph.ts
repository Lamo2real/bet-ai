/**
 * Morph a pick in place (DON'T BET turns the card into the skipped row, Undo turns it back, a manual
 * refresh lets picks that ran out of time leave). One view transition per rec-{id}, over --dur-move on
 * --ease-standard. Only the cards on or near the screen get a name, and only for the length of the
 * transition, so a route change never has to capture twenty cards.
 *
 * Without the View Transitions API the same move is a WAAPI FLIP (transform only) and a fade of the
 * morphing element. Reduced motion: an instant cut. The update always runs, and always first in line:
 * callers do their store work before they call this, so no animation can delay it.
 */
import { getMotionPreference } from '../../../lib/motion/preference';
import { playFlip } from '../../../lib/motion/useFlip';
import { startViewTransition } from '../../../lib/motion/viewTransition';
import { DUR, EASE } from '../../../lib/motion/tokens';

/** A view-transition-name for a pick id: "rec-" plus the id with anything outside [A-Za-z0-9_-] replaced. */
export function recTransitionName(id: string, part = ''): string {
  return `rec-${part ? `${part}-` : ''}${id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

/** How far outside the viewport a card may be and still take part (one screen). */
const NEAR_SCREENS = 1;

function nearScreen(el: Element): boolean {
  const r = el.getBoundingClientRect();
  const vh = window.innerHeight || document.documentElement.clientHeight;
  return r.bottom > -vh * NEAR_SCREENS && r.top < vh * (1 + NEAR_SCREENS);
}

/** Only the latest morph clears the names, so a quick second skip is not cut short by the first. */
let generation = 0;

function supportsViewTransitions(): boolean {
  return typeof document !== 'undefined' && typeof (document as Document & { startViewTransition?: unknown }).startViewTransition === 'function';
}

/**
 * Run `update` (it must change the DOM synchronously, for example with flushSync) and let the pick
 * wrappers in `scope` (elements with data-rec-id) move from where they were to where they land.
 * Resolves once the move is over (or at once without motion).
 */
export function morphPicks(scope: ParentNode | null, update: () => void): Promise<void> {
  if (!scope || typeof window === 'undefined' || getMotionPreference() === 'reduced') {
    update();
    return Promise.resolve();
  }
  const items = [...scope.querySelectorAll<HTMLElement>('[data-rec-id]')].filter(nearScreen);

  if (supportsViewTransitions()) {
    const root = document.documentElement;
    for (const el of items) {
      el.style.setProperty('view-transition-name', recTransitionName(el.dataset.recId ?? ''));
      el.style.setProperty('view-transition-class', 'rec-morph');
    }
    root.dataset.vt = 'picks';
    const mine = ++generation;
    const clear = () => {
      if (mine !== generation) return;
      for (const el of scope.querySelectorAll<HTMLElement>('[data-rec-id]')) {
        el.style.removeProperty('view-transition-name');
        el.style.removeProperty('view-transition-class');
      }
      delete root.dataset.vt;
    };
    return startViewTransition(() => {
      update();
      // Cards that arrived with the update get their names too, so they fade in as themselves.
      for (const el of scope.querySelectorAll<HTMLElement>('[data-rec-id]')) {
        if (!el.style.getPropertyValue('view-transition-name') && nearScreen(el)) {
          el.style.setProperty('view-transition-name', recTransitionName(el.dataset.recId ?? ''));
          el.style.setProperty('view-transition-class', 'rec-morph');
        }
      }
    }).finally(clear);
  }

  // FLIP fallback: First, run the update, then Last, Invert, Play (translate only, text never scales).
  const first = new Map(items.map((el) => [el.dataset.recId ?? '', el.getBoundingClientRect()]));
  update();
  const animations: Animation[] = [];
  for (const el of scope.querySelectorAll<HTMLElement>('[data-rec-id]')) {
    const before = first.get(el.dataset.recId ?? '');
    if (!before) continue;
    const moved = playFlip(el, before, { translateOnly: true, duration: DUR.move, easing: EASE.standard });
    if (moved) animations.push(moved);
    if (el.dataset.morphing !== undefined && typeof el.animate === 'function') {
      animations.push(el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: DUR.move, easing: EASE.standard }));
    }
  }
  return Promise.all(animations.map((a) => a.finished.catch(() => undefined))).then(() => undefined);
}

/** How long the pick-to-detail names may stay on a list card before they are taken off regardless. */
const SHARED_NAME_MS = 1000;

/**
 * Pick to detail: give the parts that travel to the detail page (match title, odds, chips) their shared
 * view-transition names for one route transition. Then take them off again: once that transition has
 * finished, or (when the navigation did not happen, or there is no transition) after SHARED_NAME_MS, so
 * they never join later route transitions or skip morphs. A card that left with the old route needs nothing.
 */
export function nameSharedParts(id: string, parts: readonly [HTMLElement | null, string][]): void {
  for (const [el, part] of parts) el?.style.setProperty('view-transition-name', recTransitionName(id, part));
  const clear = () => {
    for (const [el] of parts) if (el?.isConnected) el.style.removeProperty('view-transition-name');
  };
  const timer = window.setTimeout(clear, SHARED_NAME_MS);
  // Chromium exposes the running transition; finish there as soon as it does.
  requestAnimationFrame(() => {
    const vt = (document as Document & { activeViewTransition?: { finished: Promise<unknown> } | null }).activeViewTransition;
    vt?.finished.finally(() => {
      window.clearTimeout(timer);
      clear();
    });
  });
}
