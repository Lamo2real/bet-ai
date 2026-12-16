import type { ComponentType } from 'react';
import type { RouteObject } from 'react-router-dom';
import { AuthCallbackPage, RequireAuth } from '../auth/AuthScreens';
import { AppLoading } from './AppLoading';
import { AppShell } from './AppShell';
import { RouteError } from './RouteError';
import type { RouteHandle } from './TopBar';

/**
 * Page modules are lazy loaded. CONTRACT for page files in src/pages/<area>/:
 * the file must `export default` a component with no props. Page titles and
 * eyebrows (only where they add something) shown in the top bar come from `handle` below, not from the page.
 */
const page = (load: () => Promise<{ default: ComponentType }>) => async () => {
  const mod = await load();
  return { Component: mod.default };
};

/** Title and an optional eyebrow. An eyebrow must add something: never a repeat of the title. */
const h = (title: string, eyebrow?: string): RouteHandle => ({ title, eyebrow });

export const routes: RouteObject[] = [
  // Cognito sends the browser back here. It sits outside RequireAuth on purpose.
  { path: '/auth/callback', element: <AuthCallbackPage /> },
  {
    path: '/',
    element: (
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    ),
    errorElement: <RouteError />,
    // Shown until the first lazy page is ready, so the first paint is never empty (and React Router has
    // a fallback for the initial load).
    hydrateFallbackElement: <AppLoading />,
    children: [
      { index: true, handle: h('Home'), lazy: page(() => import('../pages/overview/OverviewPage')) },
      { path: 'picks', handle: h('Picks', 'AI suggestions'), lazy: page(() => import('../pages/picks/PicksPage')) },
      {
        path: 'picks/:id',
        handle: h('Pick details', 'AI suggestion'),
        lazy: page(() => import('../pages/picks/RecommendationDetailPage')),
      },
      { path: 'live', handle: h('Live matches', 'Watching now'), lazy: page(() => import('../pages/live/LivePage')) },
      { path: 'bets', handle: h('My bets', 'History'), lazy: page(() => import('../pages/bets/BetsPage')) },
      { path: 'accounts', handle: h('Accounts', 'Bookmakers'), lazy: page(() => import('../pages/accounts/AccountsPage')) },
      {
        path: 'performance',
        handle: h('Results', 'How the picks did'),
        lazy: page(() => import('../pages/performance/PerformancePage')),
      },
      { path: 'settings', handle: h('Settings', 'Your rules'), lazy: page(() => import('../pages/settings/SettingsPage')) },
      { path: 'settings/*', handle: h('Settings', 'Your rules'), lazy: page(() => import('../pages/settings/SettingsPage')) },
      { path: 'admin', handle: h('People', 'Administrator'), lazy: page(() => import('../pages/admin/AdminPage')) },
      { path: 'admin/ai', handle: h('AI keys and limits', 'Administrator'), lazy: page(() => import('../pages/admin/AdminAiPage')) },
      {
        path: 'admin/:id',
        handle: h('Person', 'Administrator'),
        lazy: page(() => import('../pages/admin/AdminPersonPage')),
      },
      { path: 'health', handle: h('System health', 'Is it working?'), lazy: page(() => import('../pages/health/HealthPage')) },
      { path: 'get-app', handle: h('Get the app', 'Mac, Windows, Linux, phones'), lazy: page(() => import('../pages/getapp/GetAppPage')) },
      // No eyebrow on Help: "Plain words" only repeated what the title already says.
      { path: 'help', handle: h('Help', ''), lazy: page(() => import('../pages/help/HelpPage')) },
      { path: '*', handle: h('Page not found', 'Error 404'), lazy: page(() => import('./NotFoundPage')) },
    ],
  },
];
