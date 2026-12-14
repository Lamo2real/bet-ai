import { useEffect } from 'react';

export const SCROLL_IDLE_MS = 120;

let users = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let scrolling = false;
const listeners = new Set<() => void>();

function set(next: boolean) {
  if (scrolling === next) return;
  scrolling = next;
  const root = document.documentElement;
  if (next) root.setAttribute('data-scrolling', '');
  else root.removeAttribute('data-scrolling');
  listeners.forEach((l) => l());
}

function onScroll() {
  set(true);
  clearTimeout(timer);
  timer = setTimeout(() => set(false), SCROLL_IDLE_MS);
}

/** True while html[data-scrolling] is set. */
export function isScrolling(): boolean {
  return scrolling;
}

/** Listen for the flag turning on or off (not for every scroll event). */
export function subscribeScrolling(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Install the one passive scroll listener (reference counted). Returns the uninstall function. */
export function installScrollingFlag(): () => void {
  if (typeof window === 'undefined') return () => undefined;
  users += 1;
  if (users === 1) window.addEventListener('scroll', onScroll, { passive: true, capture: true });
  return () => {
    users -= 1;
    if (users === 0) {
      window.removeEventListener('scroll', onScroll, { capture: true });
      clearTimeout(timer);
      set(false);
    }
  };
}

/**
 * Sets html[data-scrolling] while the page (or any scroller) scrolls, cleared 120 ms after the last
 * scroll event. Glass drops in-view refraction while it is set. One listener for the whole app.
 */
export function useScrollingFlag(): void {
  useEffect(() => installScrollingFlag(), []);
}
