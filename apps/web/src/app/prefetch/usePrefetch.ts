import { useEffect, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { prefetchIdleData, prefetchTabData } from '../../api/prefetch';
import { prefetchAllRoutes, prefetchRoute } from './routeModules';

export interface PrefetchHandlers {
  onPointerEnter: () => void;
  onFocus: () => void;
  onTouchStart: () => void;
}

/**
 * Handlers for a navigation link: pointing at it, focusing it or touching it starts loading the page
 * code and the lists it shows, so the click finds both ready. Cheap to call many times (see
 * api/prefetch.ts): a fresh answer or a chunk already loaded is never asked for again.
 */
export function usePrefetchHandlers(to: string): PrefetchHandlers {
  const qc = useQueryClient();
  return useMemo(() => {
    const path = to.split('#', 1)[0]!;
    const run = () => {
      prefetchRoute(path);
      prefetchTabData(qc, path);
    };
    return { onPointerEnter: run, onFocus: run, onTouchStart: run };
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
 * Once the first page is on screen and the browser is idle: load the code of every page, then the
 * lists of every tab (api/prefetch.ts). After that, every tab opens from memory. Skipped when the browser
 * asks to save data.
 */
export function usePrefetchOnIdle(): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (prefersSavingData()) return;
    const w = globalThis as IdleWindow;
    let cancelData: () => void = () => undefined;
    const run = () => {
      prefetchAllRoutes();
      cancelData = prefetchIdleData(qc);
    };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
      return () => {
        w.cancelIdleCallback?.(id);
        cancelData();
      };
    }
    const t = setTimeout(run, 200);
    return () => {
      clearTimeout(t);
      cancelData();
    };
  }, [qc]);
}
