import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, SIGN_IN_UNREACHABLE_MESSAGE, api, call, setAuthTokenProvider, setUnauthorizedHandler } from '../api/client';
import type { CognitoConfig } from './config';
import { CognitoError } from './cognito/idp';
import type { CognitoClient } from './cognito/types';
import { AuthSession, SIGN_IN_ERROR, SIGN_IN_UNREACHABLE, safePath } from './session';

const config: CognitoConfig = {
  mode: 'cognito',
  region: 'eu-north-1',
  userPoolId: 'eu-north-1_abc',
  clientId: 'client123',
  hostedDomain: 'https://login.example.test',
  redirectUri: 'https://app.example.test/auth/callback',
  logoutUri: 'https://app.example.test/',
};

function memoryStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    map: m,
  };
}

const tokens = (over: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ access_token: 'access-1', refresh_token: 'refresh-1', id_token: 'id-1', expires_in: 3600, ...over }), {
    status: 200,
  });

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

function setup(fetchImpl: FetchImpl) {
  const storage = memoryStorage();
  const redirect = vi.fn();
  const fetchMock = vi.fn(fetchImpl);
  const session = new AuthSession(config, { fetch: fetchMock as unknown as typeof fetch, storage, redirect });
  return { session, storage, redirect, fetchMock };
}

/** Starts a sign-in and returns the callback query string Cognito would send back. */
async function startSignIn(s: ReturnType<typeof setup>, returnTo = '/picks') {
  await s.session.signIn(returnTo);
  const url = new URL(s.redirect.mock.calls[0]![0] as string);
  s.redirect.mockClear();
  return { url, state: url.searchParams.get('state')! };
}

afterEach(() => {
  vi.useRealTimers();
  setAuthTokenProvider(null);
  setUnauthorizedHandler(null);
  vi.unstubAllGlobals();
});

describe('signIn', () => {
  it('sends the person to the hosted sign-in page with the PKCE parameters', async () => {
    const s = setup(async () => tokens());
    const { url } = await startSignIn(s);
    expect(url.origin + url.pathname).toBe('https://login.example.test/oauth2/authorize');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('client123');
    expect(url.searchParams.get('redirect_uri')).toBe(config.redirectUri);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get('state')).toBeTruthy();
    expect(url.searchParams.get('client_secret')).toBeNull();
    // The verifier is stored for the round trip but never put in the address.
    expect(url.toString()).not.toContain(s.storage.map.get('betai.auth.verifier')!);
  });
});

describe('completeSignIn', () => {
  it('trades the code for tokens and returns the page the person came from', async () => {
    const s = setup(async () => tokens());
    const { state } = await startSignIn(s, '/picks');
    const verifier = s.storage.map.get('betai.auth.verifier')!;
    const returnTo = await s.session.completeSignIn(`?code=abc&state=${state}`);
    expect(returnTo).toBe('/picks');
    expect(s.fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = s.fetchMock.mock.calls[0]!;
    expect(url).toBe('https://login.example.test/oauth2/token');
    const body = new URLSearchParams(init!.body as string);
    expect(Object.fromEntries(body)).toEqual({
      grant_type: 'authorization_code',
      client_id: 'client123',
      code: 'abc',
      redirect_uri: config.redirectUri,
      code_verifier: verifier,
    });
    expect(s.session.getSnapshot().status).toBe('signedIn');
    expect(await s.session.getAccessToken()).toBe('access-1');
    // Refresh token in sessionStorage, the one-time values are gone, the id token is not kept.
    expect(s.storage.map.get('betai.auth.refresh')).toBe('refresh-1');
    // Plus the marker that this session came from the Hosted UI (for Sign out), never a token.
    expect([...s.storage.map.keys()].sort()).toEqual(['betai.auth.hosted', 'betai.auth.refresh']);
    expect(s.storage.map.get('betai.auth.hosted')).toBe('1');
    expect([...s.storage.map.values()]).not.toContain('access-1');
    expect([...s.storage.map.values()]).not.toContain('id-1');
  });

  it('rejects a state that does not match and never calls the token endpoint', async () => {
    const s = setup(async () => tokens());
    await startSignIn(s);
    await expect(s.session.completeSignIn('?code=abc&state=somebody-else')).rejects.toThrow();
    expect(s.fetchMock).not.toHaveBeenCalled();
    expect(s.session.getSnapshot()).toEqual({ status: 'error', message: SIGN_IN_ERROR, notice: null });
    expect(await s.session.getAccessToken()).toBeNull();
  });

  it('rejects a callback that was never started here, and an error answer from Cognito', async () => {
    const s = setup(async () => tokens());
    await expect(s.session.completeSignIn('?code=abc&state=x')).rejects.toThrow();
    const t = setup(async () => tokens());
    const { state } = await startSignIn(t);
    await expect(t.session.completeSignIn(`?error=access_denied&state=${state}`)).rejects.toThrow();
    expect(t.session.getSnapshot().message).toBe('We could not sign you in. Try again.');
  });

  it('shows the plain error when the token endpoint fails, and when it answers nonsense', async () => {
    const bad = setup(async () => new Response('{"error":"invalid_grant"}', { status: 400 }));
    const first = await startSignIn(bad);
    await expect(bad.session.completeSignIn(`?code=abc&state=${first.state}`)).rejects.toThrow();
    expect(bad.session.getSnapshot()).toEqual({ status: 'error', message: SIGN_IN_ERROR, notice: null });

    const odd = setup(async () => new Response('{"hello":1}', { status: 200 }));
    const second = await startSignIn(odd);
    await expect(odd.session.completeSignIn(`?code=abc&state=${second.state}`)).rejects.toThrow();
    expect(odd.session.getSnapshot().status).toBe('error');
  });

  it('uses the code only once when called twice with the same address', async () => {
    const s = setup(async () => tokens());
    const { state } = await startSignIn(s);
    const q = `?code=abc&state=${state}`;
    const [a, b] = await Promise.all([s.session.completeSignIn(q), s.session.completeSignIn(q)]);
    expect(a).toBe(b);
    expect(s.fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('refreshing', () => {
  /** Signs in with the first reply, then answers every later token request with `fetchImpl`. */
  async function signedIn(fetchImpl: FetchImpl) {
    const s = setup(async () => tokens());
    const { state } = await startSignIn(s);
    await s.session.completeSignIn(`?code=abc&state=${state}`);
    s.fetchMock.mockClear();
    s.fetchMock.mockImplementation(fetchImpl);
    return s;
  }

  it('refreshes quietly shortly before the access token runs out', async () => {
    vi.useFakeTimers();
    const replies = [tokens(), tokens({ access_token: 'access-2', refresh_token: undefined })];
    const s = setup(async () => replies.shift()!);
    const { state } = await startSignIn(s);
    await s.session.completeSignIn(`?code=abc&state=${state}`);
    expect(await s.session.getAccessToken()).toBe('access-1');
    await vi.advanceTimersByTimeAsync(3600_000 - 60_000 + 10);
    expect(s.fetchMock).toHaveBeenCalledTimes(2);
    const body = new URLSearchParams(s.fetchMock.mock.calls[1]![1]!.body as string);
    expect(Object.fromEntries(body)).toEqual({ grant_type: 'refresh_token', client_id: 'client123', refresh_token: 'refresh-1' });
    expect(await s.session.getAccessToken()).toBe('access-2');
    expect(s.storage.map.get('betai.auth.refresh')).toBe('refresh-1');
  });

  it('restores a reloaded tab from the refresh token', async () => {
    const storage = memoryStorage();
    storage.setItem('betai.auth.refresh', 'refresh-9');
    const fetchMock = vi.fn(async () => tokens({ access_token: 'access-9', refresh_token: undefined }));
    const session = new AuthSession(config, { fetch: fetchMock as unknown as typeof fetch, storage, redirect: vi.fn() });
    expect(session.getSnapshot().status).toBe('restoring');
    await session.restore();
    expect(session.getSnapshot().status).toBe('signedIn');
    expect(await session.getAccessToken()).toBe('access-9');
  });

  it('falls back to the sign-in screen when Cognito refuses the refresh token', async () => {
    const storage = memoryStorage();
    storage.setItem('betai.auth.refresh', 'old');
    const fetchMock = vi.fn(async () => new Response('{"error":"invalid_grant"}', { status: 400 }));
    const session = new AuthSession(config, { fetch: fetchMock as unknown as typeof fetch, storage, redirect: vi.fn() });
    await session.restore();
    expect(session.getSnapshot().status).toBe('signedOut');
    expect(storage.map.size).toBe(0);
  });

  it('refreshes once on a 401 and repeats the request with the new token', async () => {
    const seen: (string | null)[] = [];
    const s = await signedIn(async () => tokens({ access_token: 'access-2', refresh_token: undefined }));
    setAuthTokenProvider(() => s.session.getAccessToken());
    setUnauthorizedHandler({ refresh: (r) => s.session.refresh(r), giveUp: s.session.giveUp });
    vi.stubGlobal('fetch', async (req: Request) => {
      const auth = req.headers.get('Authorization');
      seen.push(auth);
      return new Response('{}', { status: auth === 'Bearer access-2' ? 200 : 401, headers: { 'content-type': 'application/json' } });
    });
    const res = await api.GET('/v1/overview');
    expect(res.response.status).toBe(200);
    expect(seen).toEqual(['Bearer access-1', 'Bearer access-2']);
    expect(s.fetchMock).toHaveBeenCalledTimes(1);
    expect(s.session.getSnapshot().status).toBe('signedIn');
  });

  it('does not loop: a second 401 gives up and shows the sign-in screen', async () => {
    let apiCalls = 0;
    const s = await signedIn(async () => tokens({ access_token: 'access-2', refresh_token: undefined }));
    setAuthTokenProvider(() => s.session.getAccessToken());
    setUnauthorizedHandler({ refresh: (r) => s.session.refresh(r), giveUp: s.session.giveUp });
    vi.stubGlobal('fetch', async () => {
      apiCalls++;
      return new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } });
    });
    const res = await api.GET('/v1/overview');
    expect(res.response.status).toBe(401);
    expect(apiCalls).toBe(2);
    expect(s.fetchMock).toHaveBeenCalledTimes(1);
    expect(s.session.getSnapshot().status).toBe('signedOut');
    expect(s.storage.map.has('betai.auth.refresh')).toBe(false);
  });
});

describe('when the sign-in service cannot be reached', () => {
  it('keeps the session after a 401 when the refresh fails on the network, and says why', async () => {
    let tokenCalls = 0;
    const s = setup(async () => {
      tokenCalls += 1;
      if (tokenCalls === 1) return tokens();
      throw new TypeError('Failed to fetch');
    });
    const { state } = await startSignIn(s);
    await s.session.completeSignIn(`?code=abc&state=${state}`);
    setAuthTokenProvider(() => s.session.getAccessToken());
    const giveUp = vi.fn(s.session.giveUp);
    setUnauthorizedHandler({ refresh: (r) => s.session.refresh(r), giveUp });
    let apiCalls = 0;
    vi.stubGlobal('fetch', async () => {
      apiCalls += 1;
      return new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } });
    });

    const err = await call(() => api.GET('/v1/overview')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiClientError);
    expect((err as ApiClientError).message).toBe(SIGN_IN_UNREACHABLE_MESSAGE);
    expect((err as ApiClientError).message).toBe("Can't reach sign-in. Check your connection.");
    // Not signed out: the refresh token stays and the request was not repeated.
    expect(giveUp).not.toHaveBeenCalled();
    expect(apiCalls).toBe(1);
    expect(tokenCalls).toBe(2);
    expect(s.storage.map.get('betai.auth.refresh')).toBe('refresh-1');
    expect(s.session.getSnapshot().status).toBe('signedIn');
  });

  it('still gives up when Cognito refuses the refresh after a 401', async () => {
    let tokenCalls = 0;
    const s = setup(async () => {
      tokenCalls += 1;
      return tokenCalls === 1 ? tokens() : new Response('{"error":"invalid_grant"}', { status: 400 });
    });
    const { state } = await startSignIn(s);
    await s.session.completeSignIn(`?code=abc&state=${state}`);
    setAuthTokenProvider(() => s.session.getAccessToken());
    const giveUp = vi.fn(s.session.giveUp);
    setUnauthorizedHandler({ refresh: (r) => s.session.refresh(r), giveUp });
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } }));

    const res = await api.GET('/v1/overview');
    expect(res.response.status).toBe(401);
    expect(giveUp).toHaveBeenCalledTimes(1);
    expect(s.session.getSnapshot().status).toBe('signedOut');
    // The refresh token is gone. Only the Hosted UI marker stays, so a later Sign out still ends that cookie session.
    expect([...s.storage.map.keys()]).toEqual(['betai.auth.hosted']);
  });

  it('refresh() reports why it has no token', async () => {
    const storage = memoryStorage();
    storage.setItem('betai.auth.refresh', 'r1');
    const offline = new AuthSession(config, {
      fetch: vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }) as unknown as typeof fetch,
      storage,
      redirect: vi.fn(),
    });
    expect(await offline.refresh(null)).toEqual({ token: null, reason: 'network' });
    expect(storage.map.get('betai.auth.refresh')).toBe('r1');

    const refused = new AuthSession(config, {
      fetch: vi.fn(async () => new Response('{}', { status: 401 })) as unknown as typeof fetch,
      storage,
      redirect: vi.fn(),
    });
    expect(await refused.refresh(null)).toEqual({ token: null, reason: 'rejected' });
    expect(storage.map.size).toBe(0);
  });

  it('restore() keeps the refresh token and says it could not reach sign-in, then Try again works', async () => {
    const storage = memoryStorage();
    storage.setItem('betai.auth.refresh', 'refresh-9');
    let online = false;
    const fetchMock = vi.fn(async () => {
      if (!online) throw new TypeError('Failed to fetch');
      return tokens({ access_token: 'access-9', refresh_token: undefined });
    });
    const session = new AuthSession(config, { fetch: fetchMock as unknown as typeof fetch, storage, redirect: vi.fn() });
    await session.restore();
    expect(session.getSnapshot()).toEqual({ status: 'unreachable', message: SIGN_IN_UNREACHABLE, notice: null });
    expect(storage.map.get('betai.auth.refresh')).toBe('refresh-9');

    online = true;
    await session.restore();
    expect(session.getSnapshot().status).toBe('signedIn');
    expect(await session.getAccessToken()).toBe('access-9');
  });
});

describe('signOut', () => {
  it('a Hosted UI session: clears everything at once, then also ends the Hosted UI cookie session', async () => {
    const s = setup(async () => tokens());
    const { state } = await startSignIn(s);
    await s.session.completeSignIn(`?code=abc&state=${state}`);
    s.redirect.mockClear();
    s.session.signOut();
    expect(s.storage.map.size).toBe(0);
    expect(await s.session.getAccessToken()).toBeNull();
    expect(s.session.getSnapshot()).toMatchObject({ status: 'signedOut', notice: 'signedOut' });
    expect(s.redirect).toHaveBeenCalledTimes(1);
    const url = new URL(s.redirect.mock.calls[0]![0] as string);
    expect(url.pathname).toBe('/logout');
    expect(url.searchParams.get('client_id')).toBe('client123');
    expect(url.searchParams.get('logout_uri')).toBe(config.logoutUri);
  });

  it('an in-app session never leaves the app on sign out (no Cognito page)', async () => {
    const redirect = vi.fn();
    const storage = memoryStorage();
    const session = new AuthSession(config, { storage, redirect, fetch: vi.fn() as unknown as typeof fetch, client: fakeClient() });
    storage.setItem('betai.auth.hosted', '1'); // left over from an older Hosted UI session in this tab
    session.adoptTokens({ accessToken: 'a1', expiresIn: 3600, refreshToken: 'r1' });
    session.signOut();
    expect(redirect).not.toHaveBeenCalled();
    expect(storage.map.size).toBe(0);
  });

  it('revokes the refresh token with the user pool API, and still signs out when that fails', async () => {
    const client = fakeClient({ revoke: vi.fn(async () => Promise.reject(new CognitoError('Network', 'down'))) });
    const storage = memoryStorage();
    const session = new AuthSession(config, { storage, redirect: vi.fn(), fetch: vi.fn() as unknown as typeof fetch, client });
    session.adoptTokens({ accessToken: 'a1', expiresIn: 3600, refreshToken: 'r1' });
    session.signOut();
    expect(client.revoke).toHaveBeenCalledWith('r1');
    expect(session.getSnapshot().status).toBe('signedOut');
    expect(storage.map.size).toBe(0);
  });
});

function fakeClient(over: Partial<CognitoClient> = {}): CognitoClient & Record<string, ReturnType<typeof vi.fn>> {
  const no = () => vi.fn(async () => Promise.reject(new Error('not used')));
  return {
    signIn: no(),
    answerNewPassword: no(),
    answerTotp: no(),
    startTotpSetup: no(),
    finishTotpSetup: no(),
    forgotPassword: no(),
    confirmForgotPassword: no(),
    refresh: no(),
    revoke: vi.fn(async () => undefined),
    ...over,
  } as CognitoClient & Record<string, ReturnType<typeof vi.fn>>;
}

describe('in-app sign-in tokens (user pool API)', () => {
  it('adoptTokens keeps the access token in memory and only the refresh token in sessionStorage', async () => {
    const storage = memoryStorage();
    const session = new AuthSession(config, { storage, redirect: vi.fn(), fetch: vi.fn() as unknown as typeof fetch, client: fakeClient() });
    session.adoptTokens({ accessToken: 'a1', expiresIn: 3600, refreshToken: 'r1' });
    expect(session.getSnapshot().status).toBe('signedIn');
    expect(await session.getAccessToken()).toBe('a1');
    expect([...storage.map.entries()]).toEqual([['betai.auth.refresh', 'r1']]);
  });

  it('refreshes with REFRESH_TOKEN_AUTH through the client and keeps the refresh token it has', async () => {
    const refresh = vi.fn(async () => ({ accessToken: 'a2', expiresIn: 3600 }));
    const storage = memoryStorage();
    storage.setItem('betai.auth.refresh', 'r1');
    const fetchMock = vi.fn();
    const session = new AuthSession(config, { storage, redirect: vi.fn(), fetch: fetchMock as unknown as typeof fetch, client: fakeClient({ refresh }) });
    await session.restore();
    expect(refresh).toHaveBeenCalledWith('r1');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await session.getAccessToken()).toBe('a2');
    expect(storage.getItem('betai.auth.refresh')).toBe('r1');
  });

  it('a refused refresh signs out and says the session ended; a network failure keeps the session', async () => {
    const storage = memoryStorage();
    let fail: CognitoError = new CognitoError('Network', 'down');
    const refresh = vi.fn(async () => Promise.reject(fail));
    const session = new AuthSession(config, { storage, redirect: vi.fn(), fetch: vi.fn() as unknown as typeof fetch, client: fakeClient({ refresh }) });
    session.adoptTokens({ accessToken: 'a1', expiresIn: 3600, refreshToken: 'r1' });
    expect(await session.refresh('a1')).toEqual({ token: null, reason: 'network' });
    expect(session.getSnapshot().status).toBe('signedIn');
    // Throttling and Cognito's own errors also come back as HTTP 400: they keep the session too.
    for (const code of ['TooManyRequestsException', 'LimitExceededException', 'InternalErrorException']) {
      fail = new CognitoError(code, 'try later', 400);
      expect(await session.refresh('a1')).toEqual({ token: null, reason: 'network' });
      expect(session.getSnapshot().status).toBe('signedIn');
      expect(storage.getItem('betai.auth.refresh')).toBe('r1');
    }
    fail = new CognitoError('NotAuthorizedException', 'Refresh Token has expired', 400);
    expect(await session.refresh('a1')).toEqual({ token: null, reason: 'rejected' });
    expect(session.getSnapshot()).toMatchObject({ status: 'signedOut', notice: 'expired' });
    expect(storage.map.size).toBe(0);
  });
});

describe('safePath', () => {
  it('only allows paths inside the app', () => {
    expect(safePath('/picks?x=1')).toBe('/picks?x=1');
    expect(safePath('//evil.example')).toBe('/');
    expect(safePath('https://evil.example')).toBe('/');
    expect(safePath('/auth/callback?code=1')).toBe('/');
  });
});

describe('a refresh that is still on its way when the person signs out', () => {
  type Reply = { accessToken: string; expiresIn: number; refreshToken?: string };
  function pending() {
    const waiting: { resolve: (t: Reply) => void; reject: (e: unknown) => void }[] = [];
    const refresh = vi.fn(() => new Promise<Reply>((resolve, reject) => waiting.push({ resolve, reject })));
    const storage = memoryStorage();
    const session = new AuthSession(config, { storage, redirect: vi.fn(), fetch: vi.fn() as unknown as typeof fetch, client: fakeClient({ refresh }) });
    session.adoptTokens({ accessToken: 'a1', expiresIn: 3600, refreshToken: 'r1' });
    return { session, storage, refresh, waiting };
  }
  const refused = () => new CognitoError('NotAuthorizedException', 'Refresh Token has been revoked', 400);

  it('a late success does not sign them back in', async () => {
    const { session, storage, waiting } = pending();
    const run = session.refresh('a1');
    session.signOut();
    waiting[0]!.resolve({ accessToken: 'a2', expiresIn: 3600 });
    expect((await run).token).toBeNull();
    expect(session.getSnapshot()).toMatchObject({ status: 'signedOut', notice: 'signedOut' });
    expect(storage.map.size).toBe(0);
    expect(await session.getAccessToken()).toBeNull();
  });

  it('a late refusal does not turn "signed out" into "your session ended"', async () => {
    const { session, waiting } = pending();
    const run = session.refresh('a1');
    session.signOut();
    waiting[0]!.reject(refused());
    expect((await run).reason).not.toBe('rejected');
    expect(session.getSnapshot()).toMatchObject({ status: 'signedOut', notice: 'signedOut' });
  });

  it.each(['success', 'refusal'])('a late %s does not touch a new sign-in, which refreshes on its own', async (kind) => {
    const { session, storage, refresh, waiting } = pending();
    const old = session.refresh('a1');
    session.signOut();
    session.adoptTokens({ accessToken: 'b1', expiresIn: 3600, refreshToken: 's1' });
    const fresh = session.refresh('b1');
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenLastCalledWith('s1');
    if (kind === 'success') waiting[0]!.resolve({ accessToken: 'a2', expiresIn: 3600, refreshToken: 'r2' });
    else waiting[0]!.reject(refused());
    // Not "rejected": the API client would end the new session for that.
    expect(await old).toEqual({ token: null, reason: 'network' });
    expect(await session.getAccessToken()).toBe('b1');
    expect(storage.getItem('betai.auth.refresh')).toBe('s1');
    expect(session.getSnapshot().status).toBe('signedIn');
    // The old answer did not clear the new request: callers still share it.
    expect(session.refresh('b1')).toBe(fresh);
    waiting[1]!.resolve({ accessToken: 'b2', expiresIn: 3600 });
    expect(await fresh).toEqual({ token: 'b2', reason: 'ok' });
  });
});
