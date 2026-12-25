import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { CognitoConfig } from './config';
import { AuthProvider } from './AuthProvider';
import { AuthCallbackPage, RequireAuth } from './AuthScreens';
import { AuthSession } from './session';
import { createCognitoClient } from './cognito/client';
import { fakePool, type FakeUser } from './cognito/fakeCognito';
import type { CognitoClient } from './cognito/types';
import { CognitoError } from './cognito/idp';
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
  window.sessionStorage.clear();
  setAuthTokenProvider(null);
  setUnauthorizedHandler(null);
});

function renderApp(
  session: AuthSession | undefined,
  auth = config as Parameters<typeof AuthProvider>[0]['config'],
  path = '/',
  client?: CognitoClient,
) {
  return render(
    <AuthProvider config={auth} session={session} client={client}>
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
    expect(screen.getByRole('status')).toHaveTextContent('Working');
    expect(screen.getByText('This only takes a moment.')).toBeInTheDocument();
    finish(new Response(JSON.stringify({ access_token: 'a', expires_in: 3600 })));
    expect(await screen.findByRole('heading', { level: 1, name: 'The app' })).toBeInTheDocument();
  });

  it('says it could not reach the sign-in service after a reload, with Try again instead of Sign in', async () => {
    let online = false;
    const fetchMock = vi.fn(async () => {
      if (!online) throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify({ access_token: 'a', expires_in: 3600 }));
    });
    const storage = store({ 'betai.auth.refresh': 'r1' });
    const session = new AuthSession(config, { storage, redirect: vi.fn(), fetch: fetchMock as unknown as typeof fetch });
    renderApp(session);
    expect(await screen.findByRole('heading', { level: 1, name: "We couldn't reach the sign-in service" })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
    expect(storage.getItem('betai.auth.refresh')).toBe('r1');

    online = true;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'The app' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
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
    expect(await screen.findByText('We could not sign you in. Try again.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // Back to bet-ai's own sign-in, never to a Cognito page.
    expect(await screen.findByRole('heading', { level: 1, name: 'The AI does the reading. You decide.' })).toBeInTheDocument();
    expect(redirect).not.toHaveBeenCalled();
  });
});

function inApp(users: FakeUser[], wrap: (c: CognitoClient) => CognitoClient = (c) => c) {
  const pool = fakePool({ poolName: 'abc', users });
  const client = wrap(createCognitoClient({ region: 'eu-north-1', userPoolId: 'eu-north-1_abc', clientId: 'client123' }, { fetch: pool.fetch as unknown as typeof fetch }));
  const storage = store();
  const redirect = vi.fn();
  const session = new AuthSession(config, { storage, redirect, fetch: vi.fn() as unknown as typeof fetch, client });
  renderApp(session, config, '/', client);
  return { pool, storage, redirect, session };
}

const owner = (over: Partial<FakeUser> = {}): FakeUser => ({ email: 'owner@example.test', password: 'Reading-desk-42!', ...over });

async function signIn(email: string, password: string) {
  await userEvent.type(screen.getByLabelText('Email'), email);
  if (password) await userEvent.type(screen.getByLabelText('Password'), password);
  await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}

function noSecretsStored(storage: ReturnType<typeof store>) {
  for (const [k, v] of storage.map) {
    expect(k).not.toMatch(/password|session/i);
    expect(v).not.toMatch(/Reading-desk|Temp-|sess-|srp-/);
  }
  expect(JSON.stringify({ ...localStorage })).not.toMatch(/Reading-desk|Temp-|sess-/);
}

describe('SignInFlow (in-app sign-in)', () => {
  it('signs in on Edgeline itself with email and password, with the right autocomplete fields', async () => {
    const { pool, storage, redirect } = inApp([owner()]);
    const h1 = screen.getByRole('heading', { level: 1, name: 'The AI does the reading. You decide.' });
    expect(h1).toHaveFocus();
    const email = screen.getByLabelText('Email');
    expect(email).toHaveAttribute('type', 'email');
    expect(email).toHaveAttribute('autocomplete', 'username');
    expect(email).toHaveAttribute('inputmode', 'email');
    expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'current-password');
    expect(screen.getByText('Practice bets only (paper mode). No real money moves.')).toBeInTheDocument();
    await signIn('owner@example.test', 'Reading-desk-42!');
    expect(await screen.findByRole('heading', { level: 1, name: 'The app' })).toBeInTheDocument();
    expect(pool.calls.map((c) => c.op)).toEqual(['InitiateAuth', 'RespondToAuthChallenge']);
    expect(redirect).not.toHaveBeenCalled();
    expect(storage.getItem('betai.auth.refresh')).toBe('refresh-owner@example.test');
    noSecretsStored(storage);
  });

  it('checks the fields on submit, not while typing', async () => {
    inApp([owner()]);
    await userEvent.type(screen.getByLabelText('Email'), 'nope');
    expect(screen.queryByText('Enter your email, like name@example.com')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByText('Enter your email, like name@example.com')).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Email')).toHaveFocus();
    await userEvent.clear(screen.getByLabelText('Email'));
    await userEvent.type(screen.getByLabelText('Email'), 'owner@example.test');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByText('Enter your password')).toBeInTheDocument();
  });

  it('a wrong password and an unknown email read the same, and the password is cleared and focused', async () => {
    inApp([owner()]);
    await signIn('owner@example.test', 'Wrong-password-1!');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("That email and password don't match. Try again or reset your password.");
    const pw = screen.getByLabelText('Password') as HTMLInputElement;
    expect(pw.value).toBe('');
    expect(pw).toHaveFocus();
    await userEvent.clear(screen.getByLabelText('Email'));
    await signIn('nobody@example.test', 'Wrong-password-1!');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("That email and password don't match."));
  });

  it('Show and Hide switch the field type, keep focus, and keep one name with aria-pressed', async () => {
    inApp([owner()]);
    const pw = screen.getByLabelText('Password');
    const toggle = screen.getByRole('button', { name: 'Show password' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle).toHaveAttribute('aria-controls', pw.id);
    await userEvent.click(toggle);
    expect(pw).toHaveAttribute('type', 'text');
    expect(pw).toHaveFocus();
    // The name stays "Show password" (a toggle button); aria-pressed says it is on. The visible word says Hide.
    expect(screen.getByRole('button', { name: 'Show password' })).toHaveAttribute('aria-pressed', 'true');
    expect(toggle).toHaveTextContent('Hide');
  });

  it('opened from the welcome email: the email is filled in and cleaned from the address, the cursor is on the password', async () => {
    window.history.replaceState(null, '', '/?email=Owner@Example.test');
    try {
      const { pool } = inApp([owner({ password: 'Temp-pass-123456!', temporary: true })]);
      expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('owner@example.test');
      await waitFor(() => expect(screen.getByLabelText('Password')).toHaveFocus());
      expect(screen.getByRole('status')).toHaveTextContent('Paste the temporary password from your email');
      expect(window.location.search).toBe('');
      // The person can type the temporary password (or paste it): the link never carried it.
      await userEvent.type(screen.getByLabelText('Password'), 'Temp-pass-123456!');
      await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
      expect(await screen.findByRole('heading', { level: 1, name: 'Choose your own password' })).toBeInTheDocument();
      expect(screen.getByText(/Choose a password that only you know/)).toBeInTheDocument();
      expect(pool.calls.length).toBeGreaterThan(0);
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('ignores a link that carries a password or a broken email', async () => {
    window.history.replaceState(null, '', '/?email=nope&password=Temp-pass-123456!');
    try {
      inApp([owner()]);
      expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('');
      expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('');
      expect(screen.queryByText(/Paste the temporary password/)).not.toBeInTheDocument();
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('first sign-in with a temporary password: choose your own, with the checklist, then into the app', async () => {
    const { storage, pool } = inApp([owner({ password: 'Temp-pass-123456!', temporary: true })]);
    await signIn('owner@example.test', 'Temp-pass-123456!');
    const h1 = await screen.findByRole('heading', { level: 1, name: 'Choose your own password' });
    await waitFor(() => expect(h1).toHaveFocus());
    const hidden = document.querySelector('input[autocomplete="username"]') as HTMLInputElement;
    expect(hidden.value).toBe('owner@example.test');
    expect(hidden).toHaveAttribute('readonly');
    const np = screen.getByLabelText('New password');
    expect(np).toHaveAttribute('autocomplete', 'new-password');
    expect(np.getAttribute('passwordrules')).toContain('minlength: 14');
    expect(screen.getByText('At least 14 characters').closest('li')).not.toHaveAttribute('data-met');
    await userEvent.type(np, 'Reading-desk-42!');
    expect(screen.getByText('At least 14 characters').closest('li')).toHaveAttribute('data-met');
    expect(screen.getByText('A symbol, like ! or #').closest('li')).toHaveTextContent(', done');
    await userEvent.type(screen.getByLabelText('Type it again'), 'Reading-desk-43!');
    await userEvent.click(screen.getByRole('button', { name: 'Save password' }));
    expect(screen.getByText("The two passwords don't match")).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('Type it again'));
    await userEvent.type(screen.getByLabelText('Type it again'), 'Reading-desk-42!');
    await userEvent.click(screen.getByRole('button', { name: 'Save password' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'The app' })).toBeInTheDocument();
    expect(pool.calls.at(-1)!.body.ChallengeResponses).toEqual({ USERNAME: 'uid-owner', NEW_PASSWORD: 'Reading-desk-42!' });
    noSecretsStored(storage);
  });

  it('says the new password is saved before the code app step, and never asks for the temporary one again', async () => {
    window.history.replaceState(null, '', '/?email=owner@example.test');
    try {
      let timedOut = false;
      inApp([owner({ password: 'Temp-pass-123456!', temporary: true, totp: 'setup' })], (c) => ({
        ...c,
        finishTotpSetup: async () => {
          timedOut = true;
          throw new CognitoError('NotAuthorizedException', 'Invalid session for the user, session is expired.', 400);
        },
      }));
      await userEvent.type(screen.getByLabelText('Password'), 'Temp-pass-123456!');
      await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
      await screen.findByRole('heading', { level: 1, name: 'Choose your own password' });
      await userEvent.type(screen.getByLabelText('New password'), 'Reading-desk-42!');
      await userEvent.type(screen.getByLabelText('Type it again'), 'Reading-desk-42!');
      await userEvent.click(screen.getByRole('button', { name: 'Save password' }));
      await screen.findByRole('heading', { level: 1, name: 'Add a sign-in code app' });
      expect(screen.getByText('Your new password is saved')).toBeInTheDocument();
      await userEvent.type(await screen.findByLabelText('6-digit code'), '123456');
      await userEvent.click(screen.getByRole('button', { name: 'Turn on codes' }));
      expect(await screen.findByText('Your new password is saved. Sign in with your new password.')).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent('That took too long.');
      expect(timedOut).toBe(true);

      // A reload of the same tab.
      cleanup();
      inApp([owner()]);
      expect(screen.getByRole('status')).toHaveTextContent('Sign in with your new password.');
      expect(screen.queryByText(/temporary password/)).not.toBeInTheDocument();
      // Once signed in, the note is gone.
      await userEvent.type(screen.getByLabelText('Password'), 'Reading-desk-42!');
      await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
      await screen.findByRole('heading', { level: 1, name: 'The app' });
      expect(window.sessionStorage.getItem('betai.newPasswordSaved')).toBeNull();
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('the code screen says what to do after losing the phone', async () => {
    inApp([owner({ totp: 'on' })]);
    await signIn('owner@example.test', 'Reading-desk-42!');
    await screen.findByRole('heading', { level: 1, name: 'Enter your sign-in code' });
    expect(screen.getByText('Lost your phone? Ask the person who added you.')).toBeInTheDocument();
  });

  it('a sign-in code from the authenticator app, with the plain wrong-code message', async () => {
    inApp([owner({ totp: 'on' })]);
    await signIn('owner@example.test', 'Reading-desk-42!');
    await screen.findByRole('heading', { level: 1, name: 'Enter your sign-in code' });
    const code = screen.getByLabelText('6-digit code');
    expect(code).toHaveAttribute('autocomplete', 'one-time-code');
    expect(code).toHaveAttribute('inputmode', 'numeric');
    await userEvent.type(code, '11 22 33');
    expect((code as HTMLInputElement).value).toBe('112233');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText("That code isn't right. Codes change every 30 seconds, so use the newest one.")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('6-digit code'), '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'The app' })).toBeInTheDocument();
  });

  it('sets up the code app (MFA_SETUP) with the key in groups of four', async () => {
    inApp([owner({ totp: 'setup' })]);
    await signIn('owner@example.test', 'Reading-desk-42!');
    await screen.findByRole('heading', { level: 1, name: 'Add a sign-in code app' });
    expect(await screen.findByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP')).toBeInTheDocument();
    // On a computer there is no phone button, so the key is not an "or". An app is named.
    expect(screen.getByText('Type this key into your authenticator app')).toBeInTheDocument();
    expect(screen.getByText(/On iPhone, use the Passwords app\. On other phones, use Google Authenticator\./)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('6-digit code'), '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Turn on codes' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'The app' })).toBeInTheDocument();
  });

  it('forgot password: send code, enter code and new password, then straight in', async () => {
    const { pool } = inApp([owner({ password: 'Old-password-123!' })]);
    await userEvent.type(screen.getByLabelText('Email'), 'owner@example.test');
    await userEvent.click(screen.getByRole('button', { name: 'Forgot your password?' }));
    await screen.findByRole('heading', { level: 1, name: 'Reset your password' });
    expect(screen.getByLabelText('Email')).toHaveValue('owner@example.test');
    await userEvent.click(screen.getByRole('button', { name: 'Send code' }));
    await screen.findByRole('heading', { level: 1, name: 'Check your email' });
    expect(screen.getByText('If owner@example.test has an account, a code is on its way. It can take a minute.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Send a new code in \d+ s/ })).toHaveAttribute('aria-disabled', 'true');
    await userEvent.type(screen.getByLabelText('Code'), '000000');
    await userEvent.type(screen.getByLabelText('New password'), 'New-password-123!');
    await userEvent.type(screen.getByLabelText('Type it again'), 'New-password-123!');
    await userEvent.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(await screen.findByText('That code has expired. Send a new code.')).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('Code'));
    await userEvent.type(screen.getByLabelText('Code'), '654321');
    await userEvent.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'The app' })).toBeInTheDocument();
    expect(pool.calls.map((c) => c.op)).toEqual([
      'ForgotPassword',
      'ConfirmForgotPassword',
      'ConfirmForgotPassword',
      'InitiateAuth',
      'RespondToAuthChallenge',
    ]);
  });

  it('Back to sign in keeps the email', async () => {
    inApp([owner()]);
    await userEvent.type(screen.getByLabelText('Email'), 'owner@example.test');
    await userEvent.click(screen.getByRole('button', { name: 'Forgot your password?' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Back to sign in' }));
    expect(await screen.findByLabelText('Email')).toHaveValue('owner@example.test');
  });

  it('says "You\'re signed out" after Sign out, and revokes the refresh token', async () => {
    const { session, pool } = inApp([owner()]);
    await signIn('owner@example.test', 'Reading-desk-42!');
    await screen.findByRole('heading', { level: 1, name: 'The app' });
    act(() => session.signOut());
    expect(await screen.findByRole('status')).toHaveTextContent("You're signed out");
    await waitFor(() => expect(pool.calls.some((c) => c.op === 'RevokeToken')).toBe(true));
  });

  it('the two show toggles on the new password step have different, constant names', async () => {
    inApp([owner({ password: 'Temp-pass-123456!', temporary: true })]);
    await signIn('owner@example.test', 'Temp-pass-123456!');
    await screen.findByRole('heading', { level: 1, name: 'Choose your own password' });
    expect(screen.getByRole('button', { name: 'Show new password' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Show the password typed again' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('a space at the start or end gets its own message, not "doesn\'t meet the rules"', async () => {
    inApp([owner({ password: 'Temp-pass-123456!', temporary: true })]);
    await signIn('owner@example.test', 'Temp-pass-123456!');
    await screen.findByRole('heading', { level: 1, name: 'Choose your own password' });
    await userEvent.type(screen.getByLabelText('New password'), ' Reading-desk-42!');
    await userEvent.type(screen.getByLabelText('Type it again'), ' Reading-desk-42!');
    await userEvent.click(screen.getByRole('button', { name: 'Save password' }));
    expect(screen.getByText('Remove the space at the start or end of the password.')).toBeInTheDocument();
  });

  it('trims a space that autofill added to the email, for sign in and for every reset call', async () => {
    const { pool } = inApp([owner()]);
    await userEvent.type(screen.getByLabelText('Email'), ' owner@example.test ');
    await userEvent.click(screen.getByRole('button', { name: 'Forgot your password?' }));
    await screen.findByRole('heading', { level: 1, name: 'Reset your password' });
    await userEvent.click(screen.getByRole('button', { name: 'Send code' }));
    await screen.findByRole('heading', { level: 1, name: 'Check your email' });
    expect(screen.getByText('If owner@example.test has an account, a code is on its way. It can take a minute.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Code'), '654321');
    await userEvent.type(screen.getByLabelText('New password'), 'New-password-123!');
    await userEvent.type(screen.getByLabelText('Type it again'), 'New-password-123!');
    await userEvent.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'The app' })).toBeInTheDocument();
    for (const c of pool.calls.filter((x) => x.op === 'ForgotPassword' || x.op === 'ConfirmForgotPassword')) {
      expect(c.body.Username).toBe('owner@example.test');
    }
  });

  it('an unknown email on reset goes on to "Check your email", like a real one', async () => {
    inApp([owner()], (c) => ({
      ...c,
      forgotPassword: async () => Promise.reject(new CognitoError('UserNotFoundException', 'Username/client id combination not found.', 400)),
    }));
    await userEvent.type(screen.getByLabelText('Email'), 'nobody@example.test');
    await userEvent.click(screen.getByRole('button', { name: 'Forgot your password?' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Send code' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Check your email' })).toBeInTheDocument();
  });

  it('reset before the first sign-in says to use the temporary password first', async () => {
    inApp([owner()], (c) => ({
      ...c,
      forgotPassword: async () => Promise.reject(new CognitoError('NotAuthorizedException', 'User password cannot be reset in the current state.', 400)),
    }));
    await userEvent.type(screen.getByLabelText('Email'), 'owner@example.test');
    await userEvent.click(screen.getByRole('button', { name: 'Forgot your password?' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Send code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign in first with the temporary password from your invitation email.');
  });

  it('a failed code app setup offers Try again, and the second try works', async () => {
    let tries = 0;
    inApp([owner({ totp: 'setup' })], (c) => ({
      ...c,
      startTotpSetup: async (ch) => {
        tries++;
        if (tries === 1) throw new CognitoError('Network', 'down');
        return c.startTotpSetup(ch);
      },
    }));
    await signIn('owner@example.test', 'Reading-desk-42!');
    await screen.findByRole('heading', { level: 1, name: 'Add a sign-in code app' });
    expect(await screen.findByRole('alert')).toHaveTextContent("You're offline.");
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP')).toBeInTheDocument();
    expect(tries).toBe(2);
  });

  it('shows the offline message when the network is down', async () => {
    const client = createCognitoClient(
      { region: 'eu-north-1', userPoolId: 'eu-north-1_abc', clientId: 'client123' },
      { fetch: (async () => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof fetch },
    );
    const session = new AuthSession(config, { storage: store(), redirect: vi.fn(), fetch: vi.fn() as unknown as typeof fetch, client });
    renderApp(session, config, '/', client);
    await signIn('owner@example.test', 'Reading-desk-42!');
    expect(await screen.findByRole('alert')).toHaveTextContent("You're offline. Connect to the internet and try again.");
  });
});
