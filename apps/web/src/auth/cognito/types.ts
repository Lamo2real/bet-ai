/** What the sign-in screens need from Cognito. The real one is `createCognitoClient`; tests pass a fake. */

export interface Tokens {
  accessToken: string;
  /** Seconds. */
  expiresIn: number;
  /** Missing on a refresh reply (Cognito does not repeat it). */
  refreshToken?: string;
}

export type ChallengeKind = 'newPassword' | 'totp' | 'mfaSetup';

/** A challenge in progress. Lives in memory only (React state), valid for about 3 minutes. */
export interface Challenge {
  kind: ChallengeKind;
  /** Opaque session from Cognito. */
  session: string;
  /** The username Cognito wants in the answer (USER_ID_FOR_SRP, not the typed email). */
  username: string;
  /** The typed email, for the hidden username field and the authenticator label. */
  email: string;
}

export type AuthStep = { kind: 'tokens'; tokens: Tokens } | { kind: 'challenge'; challenge: Challenge };

export interface TotpSetup {
  /** Base32 key for the authenticator app. */
  secret: string;
  /** Session for the verify call. */
  session: string;
}

export interface CognitoClient {
  signIn(email: string, password: string): Promise<AuthStep>;
  answerNewPassword(ch: Challenge, newPassword: string): Promise<AuthStep>;
  answerTotp(ch: Challenge, code: string): Promise<AuthStep>;
  startTotpSetup(ch: Challenge): Promise<TotpSetup>;
  finishTotpSetup(ch: Challenge, setup: TotpSetup, code: string): Promise<AuthStep>;
  forgotPassword(email: string): Promise<void>;
  confirmForgotPassword(email: string, code: string, newPassword: string): Promise<void>;
  refresh(refreshToken: string): Promise<Tokens>;
  revoke(refreshToken: string): Promise<void>;
}
