import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { setAuthTokenProvider, setUnauthorizedHandler } from '../api/client';
import { CALLBACK_PATH, type AuthConfig } from './config';
import { createCognitoClient } from './cognito/client';
import type { CognitoClient, Tokens } from './cognito/types';
import { AuthSession, type AuthStatus, type SignedOutNotice } from './session';

export interface AuthContextValue {
  /** "dev": no sign-in at all. "cognito": sign-in needed. "broken": cognito was asked for but its settings are incomplete. */
  mode: AuthConfig['mode'];
  status: AuthStatus;
  message: string | null;
  /** Why the sign-in screen shows: after Sign out, or because the session ended. */
  notice: SignedOutNotice;
  /** The user pool API for the sign-in screens. Null in dev mode. */
  client: CognitoClient | null;
  /** The sign-in screens hand over the tokens here. */
  adoptTokens: (tokens: Tokens) => void;
  /** Old Hosted UI redirect. Kept for the callback path, not used by the screens. */
  signIn: (returnTo?: string) => void;
  signOut: () => void;
  /** Callback page: trade the one-time code for tokens. Resolves with the in-app path to open next. */
  completeSignIn: (search: string) => Promise<string>;
  /** Clears an error and shows the sign-in screen again. */
  reset: () => void;
}

const noop = () => {};

/** Without a provider (unit tests of single components) the app behaves as in local development. */
const DEV_VALUE: AuthContextValue = {
  mode: 'dev',
  status: 'signedIn',
  message: null,
  notice: null,
  client: null,
  adoptTokens: noop,
  signIn: noop,
  signOut: noop,
  completeSignIn: () => Promise.resolve('/'),
  reset: noop,
};

const AuthContext = createContext<AuthContextValue>(DEV_VALUE);

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}

/** True when API calls may go out: always in dev mode, after sign-in in cognito mode. */
export function useAuthReady(): boolean {
  const { mode, status } = useAuth();
  return mode === 'dev' || status === 'signedIn';
}

const OFFLINE_STATE = { status: 'signedOut' as AuthStatus, message: null, notice: null };
const noSubscribe = () => noop;

export function AuthProvider({
  config,
  session: injected,
  client: injectedClient,
  children,
}: {
  config: AuthConfig;
  session?: AuthSession;
  /** Tests pass a fake. */
  client?: CognitoClient;
  children: ReactNode;
}) {
  const [client] = useState<CognitoClient | null>(
    () => injectedClient ?? (config.mode === 'cognito' ? createCognitoClient(config) : null),
  );
  const [session] = useState<AuthSession | null>(
    () => injected ?? (config.mode === 'cognito' ? new AuthSession(config, { client }) : null),
  );

  // Connect the API client to this session. Layout effects run before any page effect, so no request goes out early.
  useLayoutEffect(() => {
    if (!session) return;
    setAuthTokenProvider(() => session.getAccessToken());
    setUnauthorizedHandler({ refresh: (rejected) => session.refresh(rejected), giveUp: session.giveUp });
    return () => {
      setAuthTokenProvider(null);
      setUnauthorizedHandler(null);
    };
  }, [session]);

  // A reload of this tab: quietly sign back in with the refresh token. Not on the callback page (it has its own code).
  useEffect(() => {
    if (session && !globalThis.location.pathname.startsWith(CALLBACK_PATH)) void session.restore();
  }, [session]);

  const state = useSyncExternalStore(
    session ? session.subscribe : noSubscribe,
    session ? session.getSnapshot : () => OFFLINE_STATE,
  );

  const signIn = useCallback((returnTo?: string) => void session?.signIn(returnTo), [session]);
  const signOut = useCallback(() => session?.signOut(), [session]);
  const completeSignIn = useCallback((search: string) => (session ? session.completeSignIn(search) : Promise.resolve('/')), [session]);
  const reset = useCallback(() => session?.reset(), [session]);
  const adoptTokens = useCallback((t: Tokens) => session?.adoptTokens(t), [session]);

  const value = useMemo<AuthContextValue>(() => {
    if (!session) {
      return config.mode === 'broken' ? { ...DEV_VALUE, mode: 'broken', status: 'error' } : DEV_VALUE;
    }
    return {
      mode: 'cognito',
      status: state.status,
      message: state.message,
      notice: state.notice,
      client,
      adoptTokens,
      signIn,
      signOut,
      completeSignIn,
      reset,
    };
  }, [session, client, config.mode, state.status, state.message, state.notice, adoptTokens, signIn, signOut, completeSignIn, reset]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
