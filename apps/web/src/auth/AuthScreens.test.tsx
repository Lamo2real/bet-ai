import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { CognitoConfig } from './config';
import { AuthProvider } from './AuthProvider';
import { AuthCallbackPage, RequireAuth } from './AuthScreens';
import { AuthSession } from './session';
import { setAuthTokenProvider, setUnauthorizedHandler } from '../api/client';

const config: CognitoConfig = {
  mode: 'cognito',
  region: 'eu-north-1',
  userPoolId: 'p',
  clientId: 'client123',
  hostedDomain: 'https://login.example.test',
  redirectUri: 'https://app.example.test/auth/callback',
  logoutUri: 'https://app.example.test/',
};

function store(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    map: m,
  };
}

afterEach(() => {
  setAuthTokenProvider(null);
  setUnauthorizedHandler(null);
});

function renderApp(session: AuthSession | undefined, auth = config as Parameters<typeof AuthProvider>[0]['config'], path = '/') {
  return render(
    <AuthProvider config={auth} session={session}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/auth/callback" element={<AuthCallbackPage />} />
          <Route
            path="*"
            element={
              <RequireAuth>
                <h1>The app</h1>
              </RequireAuth>
            }
          />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}

describe('RequireAuth', () => {
  it('dev mode shows the app with no sign-in', () => {
    renderApp(undefined, { mode: 'dev' });
    expect(screen.getByRole('heading', { level: 1, name: 'The app' })).toBeInTheDocument();
    expect(screen.queryByText('The AI does the reading. You decide.')).not.toBeInTheDocument();
  });

  it('cognito mode without a token shows one h1, a plain explanation and one big button', async () => {
    const redirect = vi.fn();
    const session = new AuthSession(config, { storage: store(), redirect, fetch: vi.fn() as unknown as typeof fetch });
    renderApp(session);
    const h1 = screen.getByRole('heading', { level: 1, name: 'The AI does the reading. You decide.' });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(h1).toHaveFocus();
    expect(screen.getByText('It looks at every match and shows you its reasons.')).toBeInTheDocument();
    expect(screen.queryByText('The app')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(redirect).toHaveBeenCalledTimes(1));
    expect(String(redirect.mock.calls[0]![0])).toContain('https://login.example.test/oauth2/authorize?');
  });

  it('the Sign in button shows "Opening sign in" and is busy while it redirects, and stays focusable', async () => {
    const redirect = vi.fn();
    const session = new AuthSession(config, { storage: store(), redirect, fetch: vi.fn() as unknown as typeof fetch });
    renderApp(session);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    const busy = await screen.findByRole('button', { name: /Opening sign in/ });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(busy).not.toBeDisabled();
  });

  it('coming back with Back (a page restored from the cache) shows the Sign in button again', async () => {
    const redirect = vi.fn();
    const session = new AuthSession(config, { storage: store(), redirect, fetch: vi.fn() as unknown as typeof fetch });
    renderApp(session);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByRole('button', { name: /Opening sign in/ });
    // A normal load does not reset it; only a page restored from the back-forward cache does.
    act(() => void window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false })));
    expect(screen.getByRole('button', { name: /Opening sign in/ })).toBeInTheDocument();
    act(() => void window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    expect(await screen.findByRole('button', { name: 'Sign in' })).not.toHaveAttribute('aria-busy');
  });

  it('shows a loading state while a reloaded tab signs back in, then the app', async () => {
    let finish!: (r: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>((r) => (finish = r)));
    const session = new AuthSession(config, {
      storage: store({ 'betai.auth.refresh': 'r1' }),
      redirect: vi.fn(),
      fetch: fetchMock as unknown as typeof fetch,
    });
    renderApp(session);
    expect(screen.getByRole('heading', { level: 1, name: 'Signing you in' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('This only takes a moment.');
    finish(new Response(JSON.stringify({ access_token: 'a', expires_in: 3600 })));
    expect(await screen.findByRole('heading', { level: 1, name: 'The app' })).toBeInTheDocument();
  });

  it('a broken config says so in plain words instead of opening the app', () => {
    renderApp(undefined, { mode: 'broken' });
    expect(screen.getByRole('heading', { level: 1, name: 'Sign in is not set up yet' })).toBeInTheDocument();
    expect(screen.queryByText('The app')).not.toBeInTheDocument();
  });
});

describe('AuthCallbackPage', () => {
  it('trades the code and opens the page the person came from', async () => {
    const storage = store({ 'betai.auth.verifier': 'v', 'betai.auth.state': 's1', 'betai.auth.return': '/' });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_in: 3600 })));
    const session = new AuthSession(config, { storage, redirect: vi.fn(), fetch: fetchMock as unknown as typeof fetch });
    renderApp(session, config, '/auth/callback?code=c1&state=s1');
    expect(await screen.findByRole('heading', { level: 1, name: 'The app' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('shows a plain error with a retry button when the state does not match', async () => {
    const storage = store({ 'betai.auth.verifier': 'v', 'betai.auth.state': 's1' });
    const redirect = vi.fn();
    const fetchMock = vi.fn();
    const session = new AuthSession(config, { storage, redirect, fetch: fetchMock as unknown as typeof fetch });
    renderApp(session, config, '/auth/callback?code=c1&state=wrong');
    expect(await screen.findByText('We could not sign you in. Please try again.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(redirect).toHaveBeenCalledTimes(1));
  });
});
