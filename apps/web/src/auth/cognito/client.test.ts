import { describe, expect, it, vi } from 'vitest';
import { createCognitoClient } from './client';
import { fakePool } from './fakeCognito';
import { CognitoError } from './idp';

const cfg = { region: 'eu-north-1', userPoolId: 'eu-north-1_Pool123', clientId: 'client123' };

function setup(users: Parameters<typeof fakePool>[0]['users']) {
  const pool = fakePool({ poolName: 'Pool123', users });
  const fetchSpy = vi.fn(pool.fetch);
  const client = createCognitoClient(cfg, { fetch: fetchSpy as unknown as typeof fetch });
  return { pool, client, fetchSpy };
}

describe('createCognitoClient', () => {
  it('signs in with SRP against a server-side verifier, and the password is never sent', async () => {
    const { client, pool, fetchSpy } = setup([{ email: 'owner@example.test', password: 'Correct-horse-9!' }]);
    const step = await client.signIn('owner@example.test', 'Correct-horse-9!');
    expect(step).toEqual({ kind: 'tokens', tokens: { accessToken: 'access-owner@example.test', expiresIn: 3600, refreshToken: 'refresh-owner@example.test' } });
    expect(pool.calls.map((c) => c.op)).toEqual(['InitiateAuth', 'RespondToAuthChallenge']);
    for (const [url, init] of fetchSpy.mock.calls) {
      expect(String(url)).toBe('https://cognito-idp.eu-north-1.amazonaws.com/');
      expect(String((init as RequestInit).body)).not.toContain('Correct-horse');
      expect((init as RequestInit).headers).toMatchObject({ 'Content-Type': 'application/x-amz-json-1.1' });
    }
    expect(pool.calls[1]!.body.ChallengeResponses).toMatchObject({ USERNAME: 'uid-owner' });
  });

  it('a wrong password and an unknown email both come back as NotAuthorized', async () => {
    const { client } = setup([{ email: 'owner@example.test', password: 'Correct-horse-9!' }]);
    await expect(client.signIn('owner@example.test', 'nope')).rejects.toMatchObject({ code: 'NotAuthorizedException' });
    await expect(client.signIn('who@example.test', 'nope')).rejects.toMatchObject({ code: 'NotAuthorizedException' });
  });

  it('first sign-in: NEW_PASSWORD_REQUIRED sends only NEW_PASSWORD (no attributes), then tokens', async () => {
    const { client, pool } = setup([{ email: 'new@example.test', password: 'Temp-pass-123456!', temporary: true }]);
    const step = await client.signIn('new@example.test', 'Temp-pass-123456!');
    expect(step.kind).toBe('challenge');
    if (step.kind !== 'challenge') return;
    expect(step.challenge).toMatchObject({ kind: 'newPassword', username: 'uid-new', email: 'new@example.test' });
    const done = await client.answerNewPassword(step.challenge, 'A-brand-new-pass-1');
    expect(done.kind).toBe('tokens');
    expect(pool.calls.at(-1)!.body.ChallengeResponses).toEqual({ USERNAME: 'uid-new', NEW_PASSWORD: 'A-brand-new-pass-1' });
  });

  it('authenticator code and code app setup', async () => {
    const { client } = setup([
      { email: 'mfa@example.test', password: 'Pass-word-12345!', totp: 'on' },
      { email: 'setup@example.test', password: 'Pass-word-12345!', totp: 'setup' },
    ]);
    const a = await client.signIn('mfa@example.test', 'Pass-word-12345!');
    if (a.kind !== 'challenge') throw new Error('expected a challenge');
    expect(a.challenge.kind).toBe('totp');
    await expect(client.answerTotp(a.challenge, '000000')).rejects.toMatchObject({ code: 'CodeMismatchException' });

    const b = await client.signIn('setup@example.test', 'Pass-word-12345!');
    if (b.kind !== 'challenge') throw new Error('expected a challenge');
    expect(b.challenge.kind).toBe('mfaSetup');
    const setupInfo = await client.startTotpSetup(b.challenge);
    expect(setupInfo.secret).toMatch(/^[A-Z2-7]+$/);
    expect((await client.finishTotpSetup(b.challenge, setupInfo, '123456')).kind).toBe('tokens');
  });

  it('reset, refresh and revoke use the right operations', async () => {
    const { client, pool } = setup([{ email: 'owner@example.test', password: 'Old-password-123!' }]);
    await client.forgotPassword('owner@example.test');
    await client.confirmForgotPassword('owner@example.test', '654321', 'New-password-123!');
    expect((await client.signIn('owner@example.test', 'New-password-123!')).kind).toBe('tokens');
    expect(await client.refresh('r1')).toEqual({ accessToken: 'access-refreshed', expiresIn: 3600, refreshToken: undefined });
    await client.revoke('r1');
    const ops = pool.calls.map((c) => c.op);
    expect(ops).toContain('ForgotPassword');
    expect(ops).toContain('ConfirmForgotPassword');
    expect(pool.calls.find((c) => c.op === 'RevokeToken')!.body).toEqual({ ClientId: 'client123', Token: 'r1' });
    expect(pool.calls.find((c) => c.body.AuthFlow === 'REFRESH_TOKEN_AUTH')!.body.AuthParameters).toEqual({ REFRESH_TOKEN: 'r1' });
  });

  it('a network failure and a timeout become offline errors', async () => {
    const down = createCognitoClient(cfg, { fetch: (async () => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof fetch });
    await expect(down.forgotPassword('x@example.test')).rejects.toEqual(new CognitoError('Network', 'network failure'));
    const slow = createCognitoClient(cfg, {
      timeoutMs: 10,
      fetch: ((_u: unknown, init: RequestInit) =>
        new Promise((_r, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as unknown as typeof fetch,
    });
    await expect(slow.forgotPassword('x@example.test')).rejects.toMatchObject({ code: 'Timeout' });
  });

  it('reads the exception name after the # in __type', async () => {
    const c = createCognitoClient(cfg, {
      fetch: (async () => new Response(JSON.stringify({ __type: 'com.amazonaws#LimitExceededException', message: 'Attempt limit exceeded' }), { status: 400 })) as unknown as typeof fetch,
    });
    await expect(c.forgotPassword('x@example.test')).rejects.toMatchObject({ code: 'LimitExceededException', status: 400 });
  });
});
