import { useEffect, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { prefetchIdleData, prefetchTabData } from '../../api/prefetch';
import { prefetchAllRoutes, prefetchRoute } from './routeModules';

export interface PrefetchHandlers {
  onPointerEnter: () => void;
  onFocus: () => void;
  onTouchStart: () => void;
  onClick: () => void;
}

/**
 * Handlers for a navigation link: pointing at it, focusing it or touching it starts loading the page
 * code and the lists it shows, so the click finds both ready. Cheap to call many times (see
 * api/prefetch.ts): a fresh answer or a chunk already loaded is never asked for again.
 */
export function usePrefetchHandlers(to: string): PrefetchHandlers {
  const qc = useQueryClient();
  return useMemo(() => {
    // The path and its search part (a filtered Picks link prefetches that filtered list).
    const path = to.split('#', 1)[0]!;
    const run = () => {
      prefetchRoute(path);
      prefetchTabData(qc, path);
    };
    // The click too: a click with no hover before it (a script, assistive technology) still loads the
    // page code and its lists side by side instead of one after the other.
    return { onPointerEnter: run, onFocus: run, onTouchStart: run, onClick: run };
  }, [qc, to]);
}

/** Does the browser ask us to save data (Save-Data, or a 2G connection)? Then nothing is fetched early. */
export function prefersSavingData(): boolean {
  const conn = (globalThis.navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } } | undefined)
    ?.connection;
  return Boolean(conn?.saveData) || conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g';
}

type IdleWindow = typeof globalThis & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (id: number) => void;
};

/** Longest wait for an idle moment before the prefetch starts anyway. */
export const IDLE_TIMEOUT_MS = 2_000;

/**
 * How long after the page's load event the idle prefetch waits before it starts. A person who taps a
 * tab straight away gets the network to themselves; the queue then loads one page at a time.
 */
export const AFTER_LOAD_MS = 1_500;

/** Calls `cb` once the document has loaded (the load event), at once if it already has. */
function afterLoad(cb: () => void): () => void {
  if (typeof document === 'undefined' || document.readyState === 'complete') {
    cb();
    return () => undefined;
  }
  const on = () => cb();
  globalThis.addEventListener('load', on, { once: true });
  return () => globalThis.removeEventListener('load', on);
}

/**
 * Once the first page is on screen: wait for the load event, then {@link AFTER_LOAD_MS}, then an idle
 * moment, and load the code of every page one at a time (routeModules.ts) and the lists of every tab
 * one request at a time (api/prefetch.ts). After that, every tab opens from memory. A hover, touch or
 * click on a link always goes first. Skipped when the browser asks to save data.
 */
export function usePrefetchOnIdle(): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (prefersSavingData()) return;
    const w = globalThis as IdleWindow;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let idleId: number | undefined;
    let cancelRoutes: () => void = () => undefined;
    let cancelData: () => void = () => undefined;
    const run = () => {
      if (cancelled) return;
      cancelRoutes = prefetchAllRoutes();
      cancelData = prefetchIdleData(qc);
    };
    const stopLoadWait = afterLoad(() => {
      timer = setTimeout(() => {
        if (cancelled) return;
        if (w.requestIdleCallback) idleId = w.requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
        else run();
      }, AFTER_LOAD_MS);
    });
    return () => {
      cancelled = true;
      stopLoadWait();
      clearTimeout(timer);
      if (idleId !== undefined) w.cancelIdleCallback?.(idleId);
      cancelRoutes();
      cancelData();
    };
  }, [qc]);
}
