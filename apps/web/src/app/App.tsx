import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createBrowserRouter } from 'react-router-dom';
import { ApiClientError } from '../api/client';
import { MetaProvider } from '../api/meta';
import { AuthProvider } from '../auth/AuthProvider';
import type { AuthConfig } from '../auth/config';
import { ToastProvider } from '../components/ui/Toast';
import { AppearanceProvider } from './AppearanceProvider';
import { routes } from './routes';
import { UpdatePrompt } from './update/UpdatePrompt';
import { ServerWakingNotice } from './ServerWakingNotice';

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        refetchOnWindowFocus: true,
        retry: (failureCount, error) => {
          // Do not hammer the server on client errors (bad request, not found, signed out).
          if (error instanceof ApiClientError && error.status >= 400 && error.status < 500) return false;
          // The client already waited about 45 s for the server to wake up: show the error now.
          if (error instanceof ApiClientError && error.wakeTimedOut) return false;
          return failureCount < 2;
        },
      },
      mutations: { retry: false },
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
