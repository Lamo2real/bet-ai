import type { ComponentType } from 'react';
import { Navigate, useParams, type RouteObject } from 'react-router-dom';
import { AuthCallbackPage, RequireAuth } from '../auth/AuthScreens';
import { AppLoading } from './AppLoading';
import { AppShell } from './AppShell';
import { RouteError } from './RouteError';
import type { RouteHandle } from './TopBar';

/**
 * Page modules are lazy loaded. CONTRACT for page files in src/pages/<area>/:
 * the file must `export default` a component with no props. The page title shown in the top bar
 * comes from `handle` below, not from the page.
 */
const page = (load: () => Promise<{ default: ComponentType }>) => async () => {
  const mod = await load();
  return { Component: mod.default };
};

const h = (title: string): RouteHandle => ({ title });

function InboxRedirect() {
  const { id = '' } = useParams();
  return <Navigate to={`/picks/${encodeURIComponent(id)}`} replace />;
}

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
      { path: 'picks', handle: h('Picks'), lazy: page(() => import('../pages/picks/PicksPage')) },
      { path: 'picks/:id', handle: h('Pick details'), lazy: page(() => import('../pages/picks/RecommendationDetailPage')) },
      // Notifications stored before the fix still link to /inbox/<id>: send them to the pick.
      { path: 'inbox/:id', element: <InboxRedirect /> },
      { path: 'live', handle: h('Matches'), lazy: page(() => import('../pages/live/LivePage')) },
      { path: 'bets', handle: h('My bets'), lazy: page(() => import('../pages/bets/BetsPage')) },
      { path: 'accounts', handle: h('Accounts'), lazy: page(() => import('../pages/accounts/AccountsPage')) },
      { path: 'performance', handle: h('Results'), lazy: page(() => import('../pages/performance/PerformancePage')) },
      // One route for the Settings field and every orchard and tree under it.
      { path: 'settings/*', handle: h('Settings'), lazy: page(() => import('../pages/settings/SettingsPage')) },
      { path: 'admin', handle: h('People'), lazy: page(() => import('../pages/admin/AdminPage')) },
      { path: 'admin/ai', handle: h('AI keys and limits'), lazy: page(() => import('../pages/admin/AdminAiPage')) },
      { path: 'admin/:id', handle: h('Person'), lazy: page(() => import('../pages/admin/AdminPersonPage')) },
      { path: 'health', handle: h('System health'), lazy: page(() => import('../pages/health/HealthPage')) },
      { path: 'get-app', handle: h('Get the app'), lazy: page(() => import('../pages/getapp/GetAppPage')) },
      { path: 'help', handle: h('Help'), lazy: page(() => import('../pages/help/HelpPage')) },
      { path: '*', handle: h('Page not found'), lazy: page(() => import('./NotFoundPage')) },
    ],
  },
];
