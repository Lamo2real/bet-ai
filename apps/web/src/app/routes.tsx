import type { ComponentType } from 'react';
import { Navigate, useParams, type RouteObject } from 'react-router-dom';
import { AuthCallbackPage, RequireAuth } from '../auth/AuthScreens';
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

/**
 * Title and an optional eyebrow. An eyebrow must add something the title and the navigation do not
 * already say; no page has one today, and the top bar keeps the line's height either way.
 */
const h = (title: string, eyebrow?: string): RouteHandle => ({ title, eyebrow });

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
      { path: 'health', handle: h('System health'), lazy: page(() => import('../pages/health/HealthPage')) },
      { path: 'help', handle: h('Help'), lazy: page(() => import('../pages/help/HelpPage')) },
      { path: '*', handle: h('Page not found'), lazy: page(() => import('./NotFoundPage')) },
    ],
  },
];
