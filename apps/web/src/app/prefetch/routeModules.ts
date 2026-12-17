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

/** Starts loading the code of the page at `pathname`. Never throws: the click retries a failure. */
export function prefetchRoute(pathname: string): void {
  const key = pageKeyFor(pathname);
  if (key) pageLoaders[key]().catch(() => undefined);
}

/** Pages every signed-in person can open, fetched when the first page is idle. Admin pages are left out. */
export const IDLE_PAGES: PageKey[] = ['overview', 'picks', 'live', 'bets', 'accounts', 'performance', 'settings', 'health', 'help', 'getApp', 'pick'];

export function prefetchAllRoutes(keys: PageKey[] = IDLE_PAGES): void {
  for (const key of keys) pageLoaders[key]().catch(() => undefined);
}
