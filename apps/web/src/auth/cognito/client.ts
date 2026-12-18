import { CognitoError, callIdp, type IdpDeps } from './idp';
import { passwordClaim, startSrp } from './srp';
import type { AuthStep, Challenge, ChallengeKind, CognitoClient, Tokens, TotpSetup } from './types';

interface AuthResult {
  AccessToken?: string;
  ExpiresIn?: number;
  RefreshToken?: string;
}
interface AuthReply {
  AuthenticationResult?: AuthResult;
  ChallengeName?: string;
  ChallengeParameters?: Record<string, string>;
  Session?: string;
}

export interface CognitoClientConfig {
  region: string;
  userPoolId: string;
  clientId: string;
}

export interface CognitoClientDeps extends IdpDeps {
  now: () => Date;
}

/** A user pool call that takes longer than this counts as offline. */
const CALL_TIMEOUT_MS = 15_000;
/** Sign out revokes in the background and never waits longer than this. */
const REVOKE_TIMEOUT_MS = 3_000;

/**
 * The challenges this pool can send: software token MFA only, no SMS or email codes, no device tracking.
 * Anything else (SMS_MFA, EMAIL_OTP, SELECT_MFA_TYPE, DEVICE_SRP_AUTH) throws UnsupportedChallenge and
 * shows the generic message. If the pool's MFA or device settings change in Terraform, add the step here.
 */
const CHALLENGES: Record<string, ChallengeKind> = {
  NEW_PASSWORD_REQUIRED: 'newPassword',
  SOFTWARE_TOKEN_MFA: 'totp',
  MFA_SETUP: 'mfaSetup',
};

function toTokens(r: AuthResult | undefined): Tokens {
  if (!r || typeof r.AccessToken !== 'string' || !r.AccessToken || typeof r.ExpiresIn !== 'number' || r.ExpiresIn <= 0) {
    throw new CognitoError('Unknown', 'unexpected reply');
  }
  return { accessToken: r.AccessToken, expiresIn: r.ExpiresIn, refreshToken: r.RefreshToken || undefined };
}

/** The real client: Cognito's user pool API from the browser, SRP for the password. */
export function createCognitoClient(config: CognitoClientConfig, deps: Partial<CognitoClientDeps> = {}): CognitoClient {
  const d: CognitoClientDeps = {
    fetch: deps.fetch ?? ((...args) => globalThis.fetch(...args)),
    timeoutMs: deps.timeoutMs ?? CALL_TIMEOUT_MS,
    now: deps.now ?? (() => new Date()),
  };
  const { region, clientId } = config;
  const poolName = config.userPoolId.slice(config.userPoolId.indexOf('_') + 1);
  const call = <T>(op: Parameters<typeof callIdp>[1], body: Record<string, unknown>, extra?: { keepalive?: boolean }) =>
    callIdp<T>(region, op, body, d, extra);

  function next(reply: AuthReply, username: string, email: string): AuthStep {
    if (reply.AuthenticationResult) return { kind: 'tokens', tokens: toTokens(reply.AuthenticationResult) };
    const kind = reply.ChallengeName ? CHALLENGES[reply.ChallengeName] : undefined;
    if (!kind || !reply.Session) throw new CognitoError('UnsupportedChallenge', reply.ChallengeName ?? 'none');
    return {
      kind: 'challenge',
      challenge: { kind, session: reply.Session, username: reply.ChallengeParameters?.USERNAME ?? username, email },
    };
  }

  const respond = async (ch: Challenge, name: string, responses: Record<string, string>, session = ch.session) =>
    next(
      await call<AuthReply>('RespondToAuthChallenge', {
        ClientId: clientId,
        ChallengeName: name,
        Session: session,
        ChallengeResponses: { USERNAME: ch.username, ...responses },
      }),
      ch.username,
      ch.email,
    );

  return {
    async signIn(email, password) {
      const srp = startSrp();
      const first = await call<AuthReply>('InitiateAuth', {
        AuthFlow: 'USER_SRP_AUTH',
        ClientId: clientId,
        AuthParameters: { USERNAME: email, SRP_A: srp.srpA },
      });
      if (first.ChallengeName !== 'PASSWORD_VERIFIER') return next(first, email, email);
      const p = first.ChallengeParameters ?? {};
      const userId = p.USER_ID_FOR_SRP;
      if (!userId || !p.SRP_B || !p.SALT || !p.SECRET_BLOCK) throw new CognitoError('Unknown', 'incomplete challenge');
      const claim = await passwordClaim({
        client: srp,
        poolName,
        userId,
        password,
        srpB: p.SRP_B,
        salt: p.SALT,
        secretBlock: p.SECRET_BLOCK,
        now: d.now(),
      });
      const reply = await call<AuthReply>('RespondToAuthChallenge', {
        ClientId: clientId,
        ChallengeName: 'PASSWORD_VERIFIER',
        Session: first.Session,
        ChallengeResponses: { USERNAME: userId, ...claim },
      });
      return next(reply, userId, email);
    },

    // NEW_PASSWORD only: never send attributes such as email or email_verified from the browser.
    answerNewPassword: (ch, newPassword) => respond(ch, 'NEW_PASSWORD_REQUIRED', { NEW_PASSWORD: newPassword }),

    answerTotp: (ch, code) => respond(ch, 'SOFTWARE_TOKEN_MFA', { SOFTWARE_TOKEN_MFA_CODE: code }),

    async startTotpSetup(ch): Promise<TotpSetup> {
      const r = await call<{ SecretCode?: string; Session?: string }>('AssociateSoftwareToken', { Session: ch.session });
      if (!r.SecretCode || !r.Session) throw new CognitoError('Unknown', 'no secret');
      return { secret: r.SecretCode, session: r.Session };
    },

    async finishTotpSetup(ch, setup, code) {
      const v = await call<{ Status?: string; Session?: string }>('VerifySoftwareToken', {
        Session: setup.session,
        UserCode: code,
        FriendlyDeviceName: 'Edgeline',
      });
      if (v.Status !== 'SUCCESS' || !v.Session) throw new CognitoError('CodeMismatchException', 'not verified');
      return respond(ch, 'MFA_SETUP', {}, v.Session);
    },

    async forgotPassword(email) {
      await call('ForgotPassword', { ClientId: clientId, Username: email });
    },

    async confirmForgotPassword(email, code, newPassword) {
      await call('ConfirmForgotPassword', { ClientId: clientId, Username: email, ConfirmationCode: code, Password: newPassword });
    },

    async refresh(refreshToken) {
      const r = await call<AuthReply>('InitiateAuth', {
        AuthFlow: 'REFRESH_TOKEN_AUTH',
        ClientId: clientId,
        AuthParameters: { REFRESH_TOKEN: refreshToken },
      });
      return toTokens(r.AuthenticationResult);
    },

    async revoke(refreshToken) {
      await callIdp(region, 'RevokeToken', { ClientId: clientId, Token: refreshToken }, { ...d, timeoutMs: REVOKE_TIMEOUT_MS }, { keepalive: true });
    },
  };
}
