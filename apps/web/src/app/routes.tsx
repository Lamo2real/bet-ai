import { Navigate, useParams, type RouteObject } from 'react-router-dom';
import { AuthCallbackPage, RequireAuth } from '../auth/AuthScreens';
import { AppLoading } from './AppLoading';
import { AppShell } from './AppShell';
import { RouteError } from './RouteError';
import type { RouteHandle } from './TopBar';
import { loadPage, type PageKey } from './prefetch/routeModules';

/**
 * Page modules are lazy loaded, through the shared loaders in ./routeModules.ts (the navigation
 * prefetches them on hover and when idle; a page the router asks for pauses the idle queue). CONTRACT for page files in src/pages/<area>/: the file must
 * `export default` a component with no props. The page title shown in the top bar comes from `handle`
 * below, not from the page.
 */
const page = (key: PageKey) => async () => {
  const mod = await loadPage(key);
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
      { index: true, handle: h('Home'), lazy: page('overview') },
      { path: 'picks', handle: h('Picks'), lazy: page('picks') },
      { path: 'picks/:id', handle: h('Pick details'), lazy: page('pick') },
      // Notifications stored before the fix still link to /inbox/<id>: send them to the pick.
      { path: 'inbox/:id', element: <InboxRedirect /> },
      { path: 'live', handle: h('Matches'), lazy: page('live') },
      { path: 'bets', handle: h('My bets'), lazy: page('bets') },
      { path: 'accounts', handle: h('Accounts'), lazy: page('accounts') },
      { path: 'performance', handle: h('Results'), lazy: page('performance') },
      // One route for the Settings field and every orchard and tree under it.
      { path: 'settings/*', handle: h('Settings'), lazy: page('settings') },
      { path: 'admin', handle: h('People'), lazy: page('admin') },
      { path: 'admin/ai', handle: h('AI keys and limits'), lazy: page('adminAi') },
      { path: 'admin/:id', handle: h('Person'), lazy: page('adminPerson') },
      { path: 'health', handle: h('System health'), lazy: page('health') },
      { path: 'get-app', handle: h('Get the app'), lazy: page('getApp') },
      { path: 'help', handle: h('Help'), lazy: page('help') },
      { path: '*', handle: h('Page not found'), lazy: page('notFound') },
    ],
  },
];
