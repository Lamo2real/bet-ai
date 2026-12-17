import type { ComponentType } from 'react';

/**
 * The code of every page, one chunk each, and a way to fetch a chunk before it is needed.
 *
 * routes.tsx loads pages through these loaders, and the navigation calls {@link prefetchRoute} when a
 * link is pointed at, focused or touched, and {@link prefetchAllRoutes} once the first page is idle.
 * A loader runs its import once: the router and the prefetch share the same promise, so a page that
 * was prefetched opens without waiting for the network. A failed import is forgotten, so the next
 * attempt (the click itself) tries again instead of reusing the error.
 */
type PageModule = { default: ComponentType };
type Loader = () => Promise<PageModule>;

function once(load: Loader): Loader {
  let pending: Promise<PageModule> | null = null;
  return () => {
    pending ??= load().catch((err: unknown) => {
      pending = null;
      throw err;
    });
    return pending;
  };
}

export const pageLoaders = {
  overview: once(() => import('../../pages/overview/OverviewPage')),
  picks: once(() => import('../../pages/picks/PicksPage')),
  pick: once(() => import('../../pages/picks/RecommendationDetailPage')),
  live: once(() => import('../../pages/live/LivePage')),
  bets: once(() => import('../../pages/bets/BetsPage')),
  accounts: once(() => import('../../pages/accounts/AccountsPage')),
  performance: once(() => import('../../pages/performance/PerformancePage')),
  settings: once(() => import('../../pages/settings/SettingsPage')),
  admin: once(() => import('../../pages/admin/AdminPage')),
  adminAi: once(() => import('../../pages/admin/AdminAiPage')),
  adminPerson: once(() => import('../../pages/admin/AdminPersonPage')),
  health: once(() => import('../../pages/health/HealthPage')),
  getApp: once(() => import('../../pages/getapp/GetAppPage')),
  help: once(() => import('../../pages/help/HelpPage')),
  notFound: once(() => import('../NotFoundPage')),
} satisfies Record<string, Loader>;

export type PageKey = keyof typeof pageLoaders;

/** Which page a path opens, or null for paths outside the app (and the page-not-found page). */
export function pageKeyFor(pathname: string): PageKey | null {
  const path = pathname.split(/[?#]/, 1)[0]!.replace(/\/+$/, '') || '/';
  if (path === '/') return 'overview';
  const [first, second] = path.slice(1).split('/');
  switch (first) {
    case 'picks':
      return second ? 'pick' : 'picks';
    case 'live':
      return 'live';
    case 'bets':
      return 'bets';
    case 'accounts':
      return 'accounts';
    case 'performance':
      return 'performance';
    case 'settings':
      return 'settings';
    case 'admin':
      if (!second) return 'admin';
      return second === 'ai' ? 'adminAi' : 'adminPerson';
    case 'health':
      return 'health';
    case 'get-app':
      return 'getApp';
    case 'help':
      return 'help';
    default:
      return null;
  }
}

/**
 * Loads that a person asked for (a click, a hover, focus or touch of a link, the search palette). While
 * one is on its way, the idle queue waits, so the page a person wants never shares the network with
 * pages they may never open.
 */
let wanted = 0;
let wantedDone: Promise<void> = Promise.resolve();
let releaseWanted: () => void = () => undefined;

/** Loads the page `key` as one a person asked for: the idle queue pauses until it has arrived. */
export function loadPage(key: PageKey): Promise<PageModule> {
  const p = pageLoaders[key]();
  if (wanted === 0) wantedDone = new Promise<void>((r) => (releaseWanted = r));
  wanted += 1;
  const settle = () => {
    wanted -= 1;
    if (wanted === 0) releaseWanted();
  };
  p.then(settle, settle);
  return p;
}

/** Resolves once no page a person asked for is still loading. */
async function whenNothingWanted(): Promise<void> {
  while (wanted > 0) await wantedDone;
}

/** Starts loading the code of the page at `pathname`. Never throws: the click retries a failure. */
export function prefetchRoute(pathname: string): void {
  const key = pageKeyFor(pathname);
  if (key) loadPage(key).catch(() => undefined);
}

/**
 * Pages every signed-in person can open, fetched one after another once the first page is idle, in
 * the order people use them most. Admin pages are left out.
 */
export const IDLE_PAGES: PageKey[] = ['picks', 'overview', 'pick', 'bets', 'live', 'performance', 'accounts', 'settings', 'health', 'help', 'getApp'];

/** Short pause between two idle loads, so the main thread and the network get a breath in between. */
export const IDLE_GAP_MS = 50;

/**
 * Loads the pages in `keys` one at a time (a page and the few shared files it needs), never all at
 * once: a burst of 30 files would make the page a person clicks wait behind them. Before each page it
 * waits until no page a person asked for is loading, so a hover, touch or click jumps the queue.
 * Returns a function that stops the queue.
 */
export function prefetchAllRoutes(
  keys: PageKey[] = IDLE_PAGES,
  gapMs: number = IDLE_GAP_MS,
  load: (key: PageKey) => Promise<unknown> = (key) => pageLoaders[key](),
): () => void {
  let stopped = false;
  void (async () => {
    for (const key of keys) {
      await whenNothingWanted();
      if (stopped) return;
      await load(key).catch(() => undefined);
      if (stopped) return;
      await new Promise((r) => setTimeout(r, gapMs));
    }
  })();
  return () => {
    stopped = true;
  };
}
