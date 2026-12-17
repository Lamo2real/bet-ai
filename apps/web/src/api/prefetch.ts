/**
 * Prefetch of the lists a tab shows, so moving between tabs shows data at once.
 *
 * - The navigation calls {@link prefetchTabData} when a link is pointed at, focused or touched, and
 *   {@link prefetchIdleData} once the first page is idle (app/prefetch/usePrefetch.ts).
 * - It uses the same key and fetch function as the page hooks (`queries` in ./hooks.ts), so the page
 *   finds the answer in the cache. TanStack Query sends nothing for an answer that is still fresh, and
 *   joins a request that is already on its way, so pointing at a link ten times sends at most one request.
 * - GET only. ACCEPT BET, DON'T BET and every other write are never prefetched, cached or repeated.
 */
import type { QueryClient } from '@tanstack/react-query';
import { pageKeyFor, type PageKey } from '../app/prefetch/routeModules';
import { filtersFromParams, toApiFilter } from '../components/features/recommendation/filterValues';
import { queries } from './hooks';
import { isServerWaking, subscribeServerWaking } from './waking';

/**
 * A prefetch refetches only answers older than this, even for lists whose page polls more often:
 * moving the pointer across the navigation must never become a burst of requests.
 */
export const PREFETCH_FRESH_MS = 30_000;

type AnyOptions =
  | ReturnType<typeof queries.overview>
  | ReturnType<typeof queries.recommendations>
  | ReturnType<typeof queries.bets>
  | ReturnType<typeof queries.fixtures>
  | ReturnType<typeof queries.accounts>
  | ReturnType<typeof queries.performance>
  | ReturnType<typeof queries.settings>
  | ReturnType<typeof queries.systemHealth>;

/**
 * The lists each page reads first (the same calls the page makes when it opens). `search` is the
 * address's search part: a Picks link with filters (`/picks?status=ACCEPTED`) asks for that list.
 */
export function tabQueries(key: PageKey, search: string = ''): AnyOptions[] {
  switch (key) {
    case 'overview':
      return [queries.overview(), queries.recommendations({ status: 'AWAITING_USER' })];
    case 'picks':
      return [queries.recommendations(toApiFilter(filtersFromParams(new URLSearchParams(search)))), queries.recommendations()];
    case 'live':
      return [queries.fixtures()];
    case 'bets':
      return [queries.bets(), queries.recommendations()];
    case 'accounts':
      return [queries.accounts()];
    case 'performance':
      return [queries.performance(), queries.recommendations()];
    case 'settings':
      return [queries.settings(), queries.accounts(), queries.fixtures()];
    case 'health':
      return [queries.systemHealth()];
    default:
      return [];
  }
}

function prefetchOne(qc: QueryClient, opts: AnyOptions): Promise<void> {
  const staleTime = Math.max(PREFETCH_FRESH_MS, typeof opts.staleTime === 'number' ? opts.staleTime : 0);
  // prefetchQuery never throws; a failed prefetch leaves the page to load (and show errors) as usual.
  return qc.prefetchQuery({ ...(opts as ReturnType<typeof queries.overview>), staleTime });
}

function prefetchAll(qc: QueryClient, options: AnyOptions[]): void {
  for (const opts of options) void prefetchOne(qc, opts);
}

/**
 * Fetches what the page at `to` (a path with an optional search part) shows first, unless the cache
 * already has a fresh answer.
 */
export function prefetchTabData(qc: QueryClient, to: string): void {
  const key = pageKeyFor(to);
  const q = to.indexOf('?');
  const search = q === -1 ? '' : to.slice(q).split('#', 1)[0]!;
  if (key) prefetchAll(qc, tabQueries(key, search));
}

/**
 * Tabs whose lists are fetched once the first page is idle: every tab in the navigation. Shared lists
 * are asked for once and lists already in the cache are skipped, so this is at most 8 small GET
 * requests once per visit.
 */
export const IDLE_DATA_TABS: PageKey[] = ['overview', 'picks', 'bets', 'live', 'accounts', 'performance', 'health', 'settings'];

/**
 * True when no request is on its way, the server is not waking up and none of the idle lists is in
 * error. One of those lists in error (the server did not wake up in time, or is down) means the
 * prefetch would only add requests to a server that is not answering: it waits until Try again or a
 * refresh has worked. Errors elsewhere (a pick that no longer exists, a failed notifications call) do
 * not stop it.
 */
function isQuiet(qc: QueryClient, keys: readonly (readonly unknown[])[]): boolean {
  if (isServerWaking() || qc.isFetching() !== 0) return false;
  const cache = qc.getQueryCache();
  return keys.every((queryKey) => cache.find({ queryKey, exact: true })?.state.status !== 'error');
}

/** How long the app must be quiet (no request on its way) before the idle prefetch starts. */
export const IDLE_QUIET_MS = 1_000;

/**
 * Prefetches the lists of {@link IDLE_DATA_TABS}, one request at a time, once the app has been quiet
 * for {@link IDLE_QUIET_MS}: the first page has its answers, nothing failed, and the server is not
 * waking up (AWS dev resumes a paused database). One at a time on purpose: on AWS, parallel requests can each start
 * their own server instance (a cold start each), while a queue reuses the one that is already warm.
 * Returns a function that stops the queue.
 */
export function prefetchIdleData(qc: QueryClient, quietMs: number = IDLE_QUIET_MS): () => void {
  let stopped = false;
  let started = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const options = IDLE_DATA_TABS.flatMap((k) => tabQueries(k));
  const keys = options.map((o) => o.queryKey);
  const run = async () => {
    started = true;
    stopWatching();
    for (const opts of options) {
      if (stopped) return;
      await prefetchOne(qc, opts);
    }
  };
  const unsubscribers: (() => void)[] = [];
  function stopWatching() {
    clearTimeout(timer);
    timer = undefined;
    for (const u of unsubscribers.splice(0)) u();
  }
  const check = () => {
    if (started || stopped) return;
    if (!isQuiet(qc, keys)) {
      clearTimeout(timer);
      timer = undefined;
      return;
    }
    timer ??= setTimeout(() => {
      timer = undefined;
      if (!started && !stopped && isQuiet(qc, keys)) void run();
    }, quietMs);
  };
  unsubscribers.push(subscribeServerWaking(check), qc.getQueryCache().subscribe(check));
  check();
  return () => {
    stopped = true;
    stopWatching();
  };
}
