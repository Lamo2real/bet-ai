import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, callWithBody } from '../api/client';
import { queryKeys } from '../api/hooks';
import { useAuthReady } from '../auth/AuthProvider';

export const DEMO_CHECK_MS = 5 * 60_000;
export const DEMO_RETRY_MS = 6_000;
const MAX_RETRIES = 4;

/** What changes when made-up matches finish: bets settle, money moves, new matches and picks appear. */
const CHANGED = [
  queryKeys.overview,
  queryKeys.recommendationsAll,
  queryKeys.betsAll,
  queryKeys.fixtures,
  queryKeys.accounts,
  queryKeys.performance,
  queryKeys.notifications,
];

/**
 * Keeps the made-up DEMO matches going while the app is open: asks the server when the app opens, when
 * the person comes back to it, and every five minutes. The server answers UPDATED
 * while there may be more to do, FRESH when there is nothing left and OFF when there is no DEMO data. A failure is silent: the pages show their own errors.
 */
export function useDemoRefresh(): void {
  const ready = useAuthReady();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!ready) return;
    let stopped = false;
    let running = false;
    let last = -Infinity;
    let timer: number | undefined;

    const check = async (attempt = 0): Promise<void> => {
      if (stopped || running || document.visibilityState === 'hidden') return;
      if (attempt === 0 && Date.now() - last < DEMO_CHECK_MS) return;
      last = Date.now();
      running = true;
      let again: number | null = null;
      try {
        const { status } = await callWithBody(() => api.POST('/v1/demo/refresh'));
        if (stopped) return;
        if (status === 'UPDATED') {
          for (const queryKey of CHANGED) void queryClient.invalidateQueries({ queryKey });
          again = 0; // results first, new picks on the next call
        }
        if (status === 'OFF') stopped = true;
        if (status === 'BUSY') again = DEMO_RETRY_MS;
      } catch {
        again = DEMO_RETRY_MS; // usually the database waking up
      } finally {
        running = false;
      }
      if (again !== null && !stopped && attempt < MAX_RETRIES) timer = window.setTimeout(() => void check(attempt + 1), again);
    };

    const onVisible = () => void check();
    void check();
    const interval = window.setInterval(onVisible, DEMO_CHECK_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      window.clearInterval(interval);
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ready, queryClient]);
}
