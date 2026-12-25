/**
 * Sign-in session for Cognito (public app client, no secret).
 *
 * People sign in on bet-ai's own screens (AuthScreens.tsx), which talk to the Cognito user pool API with
 * SRP (cognito/client.ts) and hand the tokens to `adoptTokens`. Refresh uses REFRESH_TOKEN_AUTH and sign
 * out revokes the refresh token. The old Hosted UI path (OAuth 2.0 code flow with PKCE, `signIn` and
 * `/auth/callback`) still works, so a sign-in started before the switch finishes, but nothing starts it.
 * Removal: drop `signIn`, PKCE, `/auth/callback`, KEY_HOSTED and the Hosted UI domain in Terraform together,
 * at the first release after 2027-03-01 (docs/STATUS.md lists it).
 *
 * Where things live (see docs/SECURITY.md):
 * - ACCESS TOKEN: memory only (a variable in this object). Gone on reload, never written anywhere.
 * - REFRESH TOKEN: sessionStorage only. It survives a reload of the same tab and is gone when the tab
 *   closes. It is NOT shared with other tabs. A new tab asks Cognito again, which is one click because
 *   the Cognito sign-in page remembers the person for a while.
 * - PKCE verifier, state and return path: sessionStorage, only for the redirect round trip. They are
 *   deleted the moment the callback is read.
 * - The ID token is ignored and thrown away. Nothing is ever logged.
 */
import type { CognitoConfig } from './config';
import { CognitoError } from './cognito/idp';
import type { CognitoClient, Tokens } from './cognito/types';
import { challengeFor, createVerifier, randomString } from './pkce';

export const SIGN_IN_ERROR = 'We could not sign you in. Try again.';
export const SIGN_IN_UNREACHABLE = "We couldn't reach the sign-in service. Check your connection, then try again.";

const KEY_REFRESH = 'betai.auth.refresh';
const KEY_VERIFIER = 'betai.auth.verifier';
const KEY_STATE = 'betai.auth.state';
const KEY_RETURN = 'betai.auth.return';
/** Set when this tab's session came from the old Hosted UI, so Sign out also ends that page's cookie session. */
const KEY_HOSTED = 'betai.auth.hosted';

/** Refresh this long before the access token runs out. */
const REFRESH_MARGIN_MS = 60_000;
/** A token with less time left than this counts as expired. */
const MIN_LIFETIME_MS = 15_000;

/**
 * "unreachable": a reload found a stored refresh token, but the Cognito token endpoint could not be
 * reached. The token is kept, and the screen offers Try again instead of a plain sign-in.
 */
export type AuthStatus = 'restoring' | 'signedOut' | 'exchanging' | 'signedIn' | 'error' | 'unreachable';

/**
 * The answer of a refresh. `reason` says why there is no token: "rejected" means Cognito said no (400
 * or 401) or there is no refresh token at all, so signing in again is the only way. "network" means the
 * token endpoint could not be reached (or answered with a server error): the stored token is kept.
 */
export interface RefreshResult {
  token: string | null;
  reason: 'ok' | 'network' | 'rejected';
}

/** Why the sign-in screen is showing: after Sign out, or because the session ran out. */
export type SignedOutNotice = 'signedOut' | 'expired' | null;

export interface AuthState {
  status: AuthStatus;
  /** Plain message when status is "error". */
  message: string | null;
  notice: SignedOutNotice;
}

export interface SessionDeps {
  fetch: typeof fetch;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  now: () => number;
  /** Sends the browser to another address (the Cognito pages). */
  redirect: (url: string) => void;
  /** The user pool API (sign in, refresh, revoke). Without it the old Hosted UI token endpoint is used. */
  client: CognitoClient | null;
}

function defaultDeps(): SessionDeps {
  return {
    fetch: (...args) => globalThis.fetch(...args),
    storage: globalThis.sessionStorage,
    now: () => Date.now(),
    redirect: (url) => globalThis.location.assign(url),
    client: null,
  };
}

interface TokenReply {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
}

export class AuthSession {
  private readonly config: CognitoConfig;
  private readonly deps: SessionDeps;
  private state: AuthState;
  private readonly listeners = new Set<() => void>();
  private accessToken: string | null = null;
  private expiresAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private refreshing: Promise<RefreshResult> | null = null;
  /** Goes up every time the tokens are dropped, so a refresh that started before cannot bring them back. */
  private generation = 0;
  private exchanges = new Map<string, Promise<string>>();

  constructor(config: CognitoConfig, deps: Partial<SessionDeps> = {}) {
    this.config = config;
    this.deps = { ...defaultDeps(), ...deps };
    this.state = { status: this.readStore(KEY_REFRESH) ? 'restoring' : 'signedOut', message: null, notice: null };
  }

  // ---- state, for React (useSyncExternalStore) ----

  getSnapshot = (): AuthState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private setState(status: AuthStatus, message: string | null = null, notice: SignedOutNotice = null): void {
    this.state = { status, message, notice };
    for (const l of this.listeners) l();
  }

  // ---- storage helpers (storage can be blocked, so never let it throw) ----

  private readStore(key: string): string | null {
    try {
      return this.deps.storage.getItem(key);
    } catch {
      return null;
    }
  }
  private writeStore(key: string, value: string): void {
    try {
      this.deps.storage.setItem(key, value);
    } catch {
      /* private mode: the refresh token then lives in memory only (see below) */
    }
  }
  private removeStore(key: string): void {
    try {
      this.deps.storage.removeItem(key);
    } catch {
      /* nothing to clear */
    }
  }

  // ---- step 1: send the person to the Cognito sign-in page ----

  /** `returnTo` is an in-app path to open after sign-in. */
  async signIn(returnTo = '/'): Promise<void> {
    if (!this.config.hostedDomain) {
      this.setState('error', SIGN_IN_ERROR);
      return;
    }
    try {
      const verifier = createVerifier();
      const state = randomString(24);
      const challenge = await challengeFor(verifier);
      this.writeStore(KEY_VERIFIER, verifier);
      this.writeStore(KEY_STATE, state);
      this.writeStore(KEY_RETURN, safePath(returnTo));
      const url = new URL('/oauth2/authorize', this.config.hostedDomain);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('client_id', this.config.clientId);
      url.searchParams.set('redirect_uri', this.config.redirectUri);
      url.searchParams.set('scope', 'openid email profile');
      url.searchParams.set('state', state);
      url.searchParams.set('code_challenge', challenge);
      url.searchParams.set('code_challenge_method', 'S256');
      this.deps.redirect(url.toString());
    } catch {
      this.setState('error', SIGN_IN_ERROR);
    }
  }

  // ---- step 2: the callback. Trades the one-time code for tokens ----

  /**
   * Handles the address Cognito sent the person back to (`?code=...&state=...`). Resolves with the
   * in-app path to open next. Safe to call twice with the same address (React StrictMode): the code
   * is only used once.
   */
  completeSignIn(search: string): Promise<string> {
    const existing = this.exchanges.get(search);
    if (existing) return existing;
    const run = this.exchange(search);
    this.exchanges.set(search, run);
    return run;
  }

  private async exchange(search: string): Promise<string> {
    this.setState('exchanging');
    const params = new URLSearchParams(search);
    const verifier = this.readStore(KEY_VERIFIER);
    const expectedState = this.readStore(KEY_STATE);
    const returnTo = safePath(this.readStore(KEY_RETURN) ?? '/');
    // One shot: whatever happens next, these are never used again.
    this.removeStore(KEY_VERIFIER);
    this.removeStore(KEY_STATE);
    this.removeStore(KEY_RETURN);

    const code = params.get('code');
    const state = params.get('state');
    if (params.get('error') || !code || !state || !expectedState || !verifier || state !== expectedState) {
      this.setState('error', SIGN_IN_ERROR);
      throw new Error('sign-in rejected');
    }

    try {
      const reply = await this.postToken({
        grant_type: 'authorization_code',
        client_id: this.config.clientId,
        code,
        redirect_uri: this.config.redirectUri,
        code_verifier: verifier,
      });
      this.acceptTokens(reply, null);
      this.writeStore(KEY_HOSTED, '1');
      return returnTo;
    } catch (err) {
      this.setState('error', SIGN_IN_ERROR);
      throw err;
    }
  }

  // ---- tokens ----

  private async postToken(form: Record<string, string>): Promise<TokenReply> {
    if (!this.config.hostedDomain) throw new TokenError(0);
    const res = await this.deps.fetch(new URL('/oauth2/token', this.config.hostedDomain).toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
    });
    if (!res.ok) throw new TokenError(res.status);
    return (await res.json()) as TokenReply;
  }

  private memoryRefresh: string | null = null;

  private acceptTokens(reply: TokenReply, keepRefresh: string | null): void {
    const access = reply.access_token;
    const expiresIn = reply.expires_in;
    if (typeof access !== 'string' || !access || typeof expiresIn !== 'number' || expiresIn <= 0) {
      throw new Error('unexpected token reply');
    }
    this.accessToken = access;
    this.expiresAt = this.deps.now() + expiresIn * 1000;
    // A refresh reply does not repeat the refresh token, so keep the one we have.
    const refresh = typeof reply.refresh_token === 'string' && reply.refresh_token ? reply.refresh_token : keepRefresh;
    if (refresh) {
      this.memoryRefresh = refresh;
      this.writeStore(KEY_REFRESH, refresh);
    }
    this.schedule(expiresIn * 1000);
    this.setState('signedIn');
  }

  /** Tokens from bet-ai's own sign-in screens (the user pool API). The ID token is never passed in. */
  adoptTokens(tokens: Tokens): void {
    this.removeStore(KEY_HOSTED);
    this.acceptTokens({ access_token: tokens.accessToken, expires_in: tokens.expiresIn, refresh_token: tokens.refreshToken }, null);
  }

  private currentRefreshToken(): string | null {
    return this.readStore(KEY_REFRESH) ?? this.memoryRefresh;
  }

  private schedule(lifetimeMs: number): void {
    if (this.timer) clearTimeout(this.timer);
    const wait = Math.max(5_000, lifetimeMs - REFRESH_MARGIN_MS);
    this.timer = setTimeout(() => {
      void this.refresh(null);
    }, wait);
  }

  /** On page load: if this tab still holds a refresh token, quietly get a new access token. */
  async restore(): Promise<void> {
    if (this.accessToken) return;
    if (!this.currentRefreshToken()) {
      if (this.state.status === 'restoring') this.setState('signedOut');
      return;
    }
    this.setState('restoring');
    const { token, reason } = await this.refresh(null);
    if (token || this.state.status !== 'restoring') return;
    // Cognito could not be reached: keep the refresh token and say so, with Try again (restore again).
    if (reason === 'network') this.setState('unreachable', SIGN_IN_UNREACHABLE);
    else this.setState('signedOut');
  }

  /** The access token for an API call, refreshing first when it is about to run out. */
  async getAccessToken(): Promise<string | null> {
    if (this.accessToken && this.expiresAt - this.deps.now() > MIN_LIFETIME_MS) return this.accessToken;
    if (this.state.status === 'exchanging') return null;
    if (this.currentRefreshToken()) return (await this.refresh(null)).token;
    return null;
  }

  /**
   * Get a new access token with the refresh token. Many callers at once share one request.
   * `rejected` is the token the API just refused: if a newer one is already here, use that.
   */
  refresh(rejected: string | null): Promise<RefreshResult> {
    if (rejected && this.accessToken && this.accessToken !== rejected && this.expiresAt - this.deps.now() > MIN_LIFETIME_MS) {
      return Promise.resolve({ token: this.accessToken, reason: 'ok' });
    }
    if (this.refreshing) return this.refreshing;
    const refreshToken = this.currentRefreshToken();
    if (!refreshToken) return Promise.resolve({ token: null, reason: 'rejected' });
    const client = this.deps.client;
    const generation = this.generation;
    // Signed out (or signed out and in again) while this was on its way: the answer belongs to nobody.
    // "network" on purpose: "rejected" would make the API client end whatever session is here now.
    const stale: RefreshResult = { token: null, reason: 'network' };
    const run = (async (): Promise<RefreshResult> => {
      try {
        if (client) {
          const t = await client.refresh(refreshToken);
          if (generation !== this.generation) return stale;
          this.acceptTokens({ access_token: t.accessToken, expires_in: t.expiresIn, refresh_token: t.refreshToken }, refreshToken);
        } else {
          const reply = await this.postToken({
            grant_type: 'refresh_token',
            client_id: this.config.clientId,
            refresh_token: refreshToken,
          });
          if (generation !== this.generation) return stale;
          this.acceptTokens(reply, refreshToken);
        }
        return { token: this.accessToken, reason: 'ok' } satisfies RefreshResult;
      } catch (err) {
        if (generation !== this.generation) return stale;
        // Cognito said no (expired or revoked): start over. A network failure keeps what we have, and so
        // does throttling: Cognito answers every error with HTTP 400, so only NotAuthorized means "refused".
        const refused =
          (err instanceof TokenError && (err.status === 400 || err.status === 401)) ||
          (err instanceof CognitoError && err.code === 'NotAuthorizedException');
        if (refused) {
          this.forget('signedOut', this.state.status === 'signedIn' ? 'expired' : null);
          return { token: null, reason: 'rejected' } satisfies RefreshResult;
        }
        return { token: null, reason: 'network' } satisfies RefreshResult;
      } finally {
        if (generation === this.generation) this.refreshing = null;
      }
    })();
    this.refreshing = run;
    return run;
  }

  /** Drops every token and shows the sign-in screen, saying the session ended. */
  giveUp = (): void => this.forget('signedOut', 'expired');

  private forget(status: AuthStatus, notice: SignedOutNotice = null): void {
    this.generation += 1;
    this.refreshing = null;
    this.accessToken = null;
    this.expiresAt = 0;
    this.memoryRefresh = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.removeStore(KEY_REFRESH);
    this.setState(status, null, notice);
  }

  // ---- sign out ----

  /**
   * Signs out on this device. Local tokens go first, so the screen changes at once. Then the refresh
   * token is revoked at Cognito (best effort, errors ignored). No redirect and no GlobalSignOut (that
   * would sign out every device). An access token already issued stays valid until it runs out (at most
   * 60 minutes), because the API's JWT check does not look up revocations (docs/SECURITY.md).
   *
   * A session that came from the old Hosted UI also leaves a cookie session on the Hosted UI domain,
   * which could sign the person back in without a password. Then the browser is sent to its /logout as
   * well, which ends it and comes back to bet-ai.
   */
  signOut(): void {
    const refreshToken = this.currentRefreshToken();
    const hosted = this.readStore(KEY_HOSTED) === '1';
    this.forget('signedOut', 'signedOut');
    this.removeStore(KEY_VERIFIER);
    this.removeStore(KEY_STATE);
    this.removeStore(KEY_RETURN);
    this.removeStore(KEY_HOSTED);
    const client = this.deps.client;
    if (client && refreshToken) void client.revoke(refreshToken).catch(() => undefined);
    if (hosted && this.config.hostedDomain) {
      const url = new URL('/logout', this.config.hostedDomain);
      url.searchParams.set('client_id', this.config.clientId);
      url.searchParams.set('logout_uri', this.config.logoutUri);
      this.deps.redirect(url.toString());
    }
  }

  /** Back to a clean sign-in screen after an error. */
  reset(): void {
    this.forget('signedOut');
  }
}

class TokenError extends Error {
  constructor(readonly status: number) {
    super(`token endpoint answered ${status}`);
  }
}

/** Only in-app paths are allowed as a return address (blocks "//evil.example" style redirects). */
export function safePath(path: string): string {
  return path.startsWith('/') && !path.startsWith('//') && !path.startsWith('/\\') && !path.startsWith('/auth/callback') ? path : '/';
}
