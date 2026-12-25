import { useState } from 'react';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createBrowserRouter } from 'react-router-dom';
import { ApiClientError } from '../api/client';
import { MetaProvider } from '../api/meta';
import { AuthProvider } from '../auth/AuthProvider';
import type { AuthConfig } from '../auth/config';
import { ToastProvider } from '../components/ui/Toast';
import { reportFailure } from '../lib/soundFeedback';
import { AppearanceProvider } from './AppearanceProvider';
import { routes } from './routes';
import { UpdatePrompt } from './update/UpdatePrompt';
import { ServerWakingNotice } from './ServerWakingNotice';
import { SessionCleanup } from './SessionCleanup';

export const QUERY_STALE_MS = 30_000;
export const QUERY_GC_MS = 30 * 60_000;

export function createQueryClient(): QueryClient {
  return new QueryClient({
    // Every change the server refuses plays the fail sound, unless the mutation says `quietFailure`.
    mutationCache: new MutationCache({
      onError: (_error, _variables, _context, mutation) => {
        if (!mutation.meta?.quietFailure) reportFailure();
      },
    }),
    defaultOptions: {
      queries: {
        // A tab opened again within 30 s shows what it had without asking the server. Older answers are
        // still shown at once and refreshed in the background (stale-while-revalidate).
        staleTime: QUERY_STALE_MS,
        // Kept for 30 minutes after the last page that used it closed, so coming back to a tab later
        // still opens instantly instead of on skeletons. The default was 5 minutes.
        gcTime: QUERY_GC_MS,
        refetchOnWindowFocus: true,
        // Offline, a request is tried and fails (error with Try again) instead of waiting on a skeleton.
        networkMode: 'always',
        refetchOnReconnect: true,
        retry: (failureCount, error) => {
          // Do not hammer the server on client errors (bad request, not found, signed out).
          if (error instanceof ApiClientError && error.status >= 400 && error.status < 500) return false;
          // The client already waited about 45 s for the server to wake up: show the error now.
          if (error instanceof ApiClientError && error.wakeTimedOut) return false;
          return failureCount < 2;
        },
      },
      // Never paused and replayed later: ACCEPT BET, STOP BETTING and settings go out on the click or fail.
      mutations: { retry: false, networkMode: 'always' },
    },
  });
}

const router = createBrowserRouter(routes);

const DEV_AUTH: AuthConfig = { mode: 'dev' };

/** `auth` comes from the runtime config (see auth/config.ts). Left out, the app runs without sign-in. */
export function App({ auth = DEV_AUTH }: { auth?: AuthConfig }) {
  const [queryClient] = useState(createQueryClient);
  return (
    <AuthProvider config={auth}>
      <QueryClientProvider client={queryClient}>
        <MetaProvider>
          <AppearanceProvider>
            <ToastProvider>
              <SessionCleanup />
              <RouterProvider router={router} />
              <UpdatePrompt />
              <ServerWakingNotice />
            </ToastProvider>
          </AppearanceProvider>
        </MetaProvider>
      </QueryClientProvider>
    </AuthProvider>
  );
}
