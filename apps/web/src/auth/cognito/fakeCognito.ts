/**
 * Test only: a tiny in-memory Cognito user pool that speaks the same JSON as cognito-idp and checks
 * SRP the way the server does (v = g^x, B = k v + g^b, S = (A v^u)^b). Used by vitest. Never bundled
 * (nothing in src imports it).
 */
import { bytesToBase64, bytesToHex, hashHex, hexToBytes, modPow, padHex, SRP_G, SRP_N, srpK } from './srp';

const enc = new TextEncoder();

async function sha256Hex(s: string): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s))));
}
async function hmac(key: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}
function join(...p: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of p) {
    out.set(x, at);
    at += x.length;
  }
  return out;
}

export interface FakeUser {
  email: string;
  password: string;
  /** NEW_PASSWORD_REQUIRED first. */
  temporary?: boolean;
  totp?: 'on' | 'setup';
}

export function fakePool(opts: { poolName: string; users: FakeUser[] }) {
  const calls: { op: string; body: Record<string, unknown> }[] = [];
  const pending = new Map<string, { user: FakeUser; userId: string; A: bigint; b: bigint; B: bigint; salt: string; secret: string }>();
  const sessions = new Map<string, { user: FakeUser; userId: string; stage: string }>();
  let n = 0;

  const err = (type: string, message: string, status = 400) =>
    new Response(JSON.stringify({ __type: type, message }), { status, headers: { 'Content-Type': 'application/x-amz-json-1.1' } });
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const tokens = (user: FakeUser) => ok({ AuthenticationResult: { AccessToken: `access-${user.email}`, ExpiresIn: 3600, RefreshToken: `refresh-${user.email}`, IdToken: 'id' } });

  function afterPassword(user: FakeUser, userId: string): Response {
    const session = `sess-${++n}`;
    if (user.temporary) {
      sessions.set(session, { user, userId, stage: 'new' });
      return ok({ ChallengeName: 'NEW_PASSWORD_REQUIRED', Session: session, ChallengeParameters: { USER_ID_FOR_SRP: userId } });
    }
    if (user.totp === 'on') {
      sessions.set(session, { user, userId, stage: 'totp' });
      return ok({ ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: session, ChallengeParameters: { USER_ID_FOR_SRP: userId } });
    }
    if (user.totp === 'setup') {
      sessions.set(session, { user, userId, stage: 'setup' });
      return ok({ ChallengeName: 'MFA_SETUP', Session: session, ChallengeParameters: { MFA_CAN_SETUP: '["SOFTWARE_TOKEN_MFA"]' } });
    }
    return tokens(user);
  }

  const fetchImpl = async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const op = String((init?.headers as Record<string, string>)['X-Amz-Target']).split('.')[1]!;
    const body = JSON.parse(String(init?.body)) as Record<string, any>;
    calls.push({ op, body });
    if (op === 'InitiateAuth' && body.AuthFlow === 'USER_SRP_AUTH') {
      const user = opts.users.find((u) => u.email === body.AuthParameters.USERNAME);
      if (!user) return err('NotAuthorizedException', 'Incorrect username or password.');
      const userId = `uid-${user.email.split('@')[0]}`;
      const b = 0x1234567890abcdefn * BigInt(++n);
      const salt = 'a1b2c3d4e5f60718';
      const x = BigInt(`0x${await hashHex(padHex(BigInt(`0x${salt}`)) + (await sha256Hex(`${opts.poolName}${userId}:${user.password}`)))}`);
      const v = modPow(SRP_G, x, SRP_N);
      const B = ((await srpK()) * v + modPow(SRP_G, b, SRP_N)) % SRP_N;
      const secret = bytesToBase64(enc.encode(`secret-${n}`));
      const session = `srp-${n}`;
      pending.set(session, { user, userId, A: BigInt(`0x${body.AuthParameters.SRP_A}`), b, B, salt, secret });
      return ok({ ChallengeName: 'PASSWORD_VERIFIER', Session: session, ChallengeParameters: { USER_ID_FOR_SRP: userId, SRP_B: B.toString(16), SALT: salt, SECRET_BLOCK: secret } });
    }
    if (op === 'InitiateAuth' && body.AuthFlow === 'REFRESH_TOKEN_AUTH') {
      return ok({ AuthenticationResult: { AccessToken: 'access-refreshed', ExpiresIn: 3600 } });
    }
    if (op === 'RespondToAuthChallenge' && body.ChallengeName === 'PASSWORD_VERIFIER') {
      const p = pending.get(body.Session);
      if (!p) return err('NotAuthorizedException', 'Invalid session for the user, session is expired.');
      pending.delete(body.Session);
      const r = body.ChallengeResponses;
      const x = BigInt(`0x${await hashHex(padHex(BigInt(`0x${p.salt}`)) + (await sha256Hex(`${opts.poolName}${p.userId}:${p.user.password}`)))}`);
      const v = modPow(SRP_G, x, SRP_N);
      const u = BigInt(`0x${await hashHex(padHex(p.A) + padHex(p.B))}`);
      const S = modPow((p.A * modPow(v, u, SRP_N)) % SRP_N, p.b, SRP_N);
      const prk = await hmac(hexToBytes(padHex(u)), hexToBytes(padHex(S)));
      const key = (await hmac(prk, join(enc.encode('Caldera Derived Key'), new Uint8Array([1])))).slice(0, 16);
      const msg = join(enc.encode(opts.poolName), enc.encode(p.userId), Uint8Array.from(atob(p.secret), (c) => c.charCodeAt(0)), enc.encode(r.TIMESTAMP));
      const expected = bytesToBase64(await hmac(key, msg));
      if (r.USERNAME !== p.userId || r.PASSWORD_CLAIM_SIGNATURE !== expected) return err('NotAuthorizedException', 'Incorrect username or password.');
      return afterPassword(p.user, p.userId);
    }
    if (op === 'RespondToAuthChallenge') {
      const s = sessions.get(body.Session);
      if (!s) return err('NotAuthorizedException', 'Invalid session for the user, session is expired.');
      if (body.ChallengeName === 'NEW_PASSWORD_REQUIRED') {
        if (String(body.ChallengeResponses.NEW_PASSWORD).length < 14) return err('InvalidPasswordException', 'Password does not conform to policy');
        s.user.password = body.ChallengeResponses.NEW_PASSWORD;
        s.user.temporary = false;
        sessions.delete(body.Session);
        return afterPassword(s.user, s.userId);
      }
      if (body.ChallengeName === 'SOFTWARE_TOKEN_MFA') {
        if (body.ChallengeResponses.SOFTWARE_TOKEN_MFA_CODE !== '123456') return err('CodeMismatchException', 'Invalid code received for user');
        return tokens(s.user);
      }
      if (body.ChallengeName === 'MFA_SETUP' && s.stage === 'verified') return tokens(s.user);
      return err('NotAuthorizedException', 'Invalid session for the user.');
    }
    if (op === 'AssociateSoftwareToken') {
      const s = sessions.get(body.Session);
      if (!s) return err('NotAuthorizedException', 'Invalid session for the user, session is expired.');
      sessions.delete(body.Session);
      const next = `assoc-${++n}`;
      sessions.set(next, { ...s, stage: 'associated' });
      return ok({ SecretCode: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', Session: next });
    }
    if (op === 'VerifySoftwareToken') {
      const s = sessions.get(body.Session);
      if (!s) return err('NotAuthorizedException', 'Invalid session for the user, session is expired.');
      if (body.UserCode !== '123456') return err('EnableSoftwareTokenMFAException', 'Code mismatch');
      sessions.delete(body.Session);
      const next = `verified-${++n}`;
      sessions.set(next, { ...s, stage: 'verified' });
      return ok({ Status: 'SUCCESS', Session: next });
    }
    if (op === 'ForgotPassword') return ok({ CodeDeliveryDetails: { DeliveryMedium: 'EMAIL', Destination: 'n***@e***' } });
    if (op === 'ConfirmForgotPassword') {
      if (body.ConfirmationCode === '000000') return err('ExpiredCodeException', 'Invalid code provided, please request a code again.');
      if (body.ConfirmationCode !== '654321') return err('CodeMismatchException', 'Invalid verification code provided, please try again.');
      const user = opts.users.find((u) => u.email === body.Username);
      if (user) user.password = body.Password;
      return ok({});
    }
    if (op === 'RevokeToken') return ok({});
    return err('UnknownOperationException', op);
  };

  return { fetch: fetchImpl, calls };
}
