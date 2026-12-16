/**
 * Shared loading and refresh states for pages.
 *
 * - `useSlow` and `SlowNote`: after about 4 s of waiting, say why in words. A paused dev database can
 *   take 13 to 15 s to wake up, and bare skeletons for that long look like a dead app.
 * - `StaleNotice`: TanStack Query keeps the data it had when a background refetch fails. Pages show the
 *   full error only when there is nothing to show (`isError` and no data). With data on screen they keep
 *   it and show this small notice instead, so a failed poll never takes away what the person is reading
 *   (or an open ACCEPT BET sheet).
 */
import { useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { Button } from '../../ui/Button';
import { useTimeZone } from './hooks';

/** After this long without an answer, the loading state says the server is waking up. */
export const SLOW_AFTER_MS = 4_000;
export const SLOW_TEXT = 'Still loading. The server can take up to 20 seconds to wake up.';

/** True once `pending` has lasted `ms`. */
export function useSlow(pending: boolean, ms: number = SLOW_AFTER_MS): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!pending) {
      setSlow(false);
      return;
    }
    const t = setTimeout(() => setSlow(true), ms);
    return () => clearTimeout(t);
  }, [pending, ms]);
  return slow;
}

/**
 * One live region for a loading page. It is in the page from the start (so screen readers announce the
 * change), reads `label` quietly at first and shows the slow line once the wait passes about 4 s.
 */
export function SlowNote({ pending, label }: { pending: boolean; label?: string }) {
  const slow = useSlow(pending);
  if (!pending) return null;
  return (
    <p role="status" className="f-slow" data-slow={slow ? '' : undefined}>
      {slow ? SLOW_TEXT : (label ?? 'Loading')}
    </p>
  );
}

/** The parts of a TanStack query result these helpers read. */
export interface RefreshableQuery {
  isError: boolean;
  isFetching: boolean;
  data: unknown;
  dataUpdatedAt: number;
  refetch: () => unknown;
}

/** True when a refetch failed but the last good answer is still there to show. */
export function isStale(q: Pick<RefreshableQuery, 'isError' | 'data'>): boolean {
  return q.isError && q.data !== undefined;
}

/** "14:05" in the given time zone (24 h clock). */
export function formatHourMinute(epochMs: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(epochMs);
  } catch {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(epochMs);
  }
}

/**
 * "Couldn't refresh. Showing what we had at HH:MM." with Try again. Renders nothing unless one of the
 * queries failed to refresh while it still has data. The time is the oldest of the failed answers.
 */
export function StaleNotice({ queries }: { queries: RefreshableQuery[] }) {
  const timeZone = useTimeZone();
  const stale = queries.filter(isStale);
  if (stale.length === 0) return null;
  const at = Math.min(...stale.map((q) => q.dataUpdatedAt).filter((t) => t > 0));
  const when = Number.isFinite(at) ? ` Showing what we had at ${formatHourMinute(at, timeZone)}.` : ' Showing what we had.';
  const fetching = stale.some((q) => q.isFetching);
  return (
    <div className="f-stale" role="status">
      <p className="f-stale__text">Couldn't refresh.{when}</p>
      <Button
        variant="ghost"
        size="sm"
        icon={<RotateCcw aria-hidden="true" />}
        loading={fetching}
        loadingLabel="Trying again"
        onClick={() => stale.forEach((q) => void q.refetch())}
      >
        Try again
      </Button>
    </div>
  );
}
