import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider, onlineManager, useMutation } from '@tanstack/react-query';
import { createQueryClient } from './App';
import { SessionCleanup } from './SessionCleanup';
import { setAuthTokenProvider, setUnauthorizedHandler } from '../api/client';
import { useAcceptRecommendation, useMe } from '../api/hooks';
import { AuthProvider, useAuth, type AuthContextValue } from '../auth/AuthProvider';
import type { CognitoConfig } from '../auth/config';
import { AuthSession } from '../auth/session';
import { resetDeclines, scheduleDecline } from '../components/features/recommendation/declineStore';
import { ToastProvider, useToast } from '../components/ui/Toast';
import { mockApi } from '../components/features/testing/render';

const config: CognitoConfig = {
  mode: 'cognito',
  region: 'eu-north-1',
  userPoolId: 'p',
  clientId: 'client123',
  hostedDomain: '',
  redirectUri: 'https://app.example.test/auth/callback',
  logoutUri: 'https://app.example.test/',
};

afterEach(() => {
  onlineManager.setOnline(true);
  resetDeclines();
  window.sessionStorage.clear();
  setAuthTokenProvider(null);
  setUnauthorizedHandler(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('offline', () => {
  it('tries an accept once, fails it, and never sends it again on reconnect', async () => {
    const api = mockApi({ 'POST /v1/recommendations/rec-1/accept': () => Promise.reject(new TypeError('offline')) });
    const qc = createQueryClient();
    let accept!: ReturnType<typeof useAcceptRecommendation>;
    function Probe() {
      accept = useAcceptRecommendation();
      return null;
    }
    render(
      <QueryClientProvider client={qc}>
        <Probe />
      </QueryClientProvider>,
    );
    onlineManager.setOnline(false);
    const body = { idempotencyKey: 'k', seenOdds: '5.00', seenStake: { amount: '5.00', currency: 'EUR' as const } };
    await act(() => expect(accept.mutateAsync({ id: 'rec-1', body })).rejects.toThrow());
    await act(async () => {
      onlineManager.setOnline(true);
      await qc.resumePausedMutations();
    });
    expect(api.calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('ends a query in an error instead of waiting for the network', async () => {
    mockApi({ 'GET /v1/me': () => Promise.reject(new TypeError('offline')) });
    const qc = createQueryClient();
    qc.setDefaultOptions({ queries: { ...qc.getDefaultOptions().queries, retry: false } });
    function Probe() {
      const me = useMe();
      return <p>{me.status}</p>;
    }
    onlineManager.setOnline(false);
    render(
      <QueryClientProvider client={qc}>
        <Probe />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('error')).toBeInTheDocument();
    expect(qc.getDefaultOptions().queries?.refetchOnReconnect).toBe(true);
  });
});

describe('SessionCleanup', () => {
  it('forgets the last person at sign out: me is fetched again, and their waiting skip is never sent', async () => {
    let who = 'first@example.test';
    let meCalls = 0;
    mockApi({
      'GET /v1/me': () => {
        meCalls += 1;
        return { body: { email: who } };
      },
    });
    const storage = new Map<string, string>();
    const session = new AuthSession(config, {
      storage: {
        getItem: (k) => storage.get(k) ?? null,
        setItem: (k, v) => void storage.set(k, v),
        removeItem: (k) => void storage.delete(k),
      },
      redirect: vi.fn(),
    });
    const tokens = { accessToken: 'a', expiresIn: 3600, refreshToken: 'r' };

    let auth!: AuthContextValue;
    let toasts!: ReturnType<typeof useToast>;
    function Me() {
      const me = useMe();
      return <p>{me.data?.email ?? 'nobody yet'}</p>;
    }
    function Page() {
      auth = useAuth();
      toasts = useToast();
      return auth.status === 'signedIn' ? <Me /> : <p>Signed out screen</p>;
    }
    const qc = createQueryClient();
    render(
      <AuthProvider config={config} session={session}>
        <QueryClientProvider client={qc}>
          <ToastProvider>
            <SessionCleanup />
            <Page />
          </ToastProvider>
        </QueryClientProvider>
      </AuthProvider>,
    );

    act(() => auth.adoptTokens(tokens));
    expect(await screen.findByText('first@example.test')).toBeInTheDocument();
    const send = vi.fn();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    act(() => {
      scheduleDecline('rec-1', send);
      toasts.toast({ title: 'Saved: something of the first person', duration: 0 });
    });

    act(() => auth.signOut());
    expect(screen.getByText('Signed out screen')).toBeInTheDocument();
    expect(qc.getQueryCache().getAll()).toHaveLength(0);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(send).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('Saved: something of the first person')).toBeNull());

    who = 'second@example.test';
    act(() => auth.adoptTokens(tokens));
    expect(screen.queryByText('first@example.test')).toBeNull();
    expect(await screen.findByText('second@example.test')).toBeInTheDocument();
    expect(meCalls).toBe(2);
  });
});
