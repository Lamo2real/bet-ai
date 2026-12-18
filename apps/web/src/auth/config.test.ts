import { describe, expect, it, vi } from 'vitest';
import { configFromEnv, loadRuntimeConfig } from './config';

const origin = 'https://app.example.test';

const terraformConfig = {
  stage: 'dev',
  apiBaseUrl: 'https://api.example.test/',
  auth: {
    mode: 'cognito',
    region: 'eu-north-1',
    userPoolId: 'eu-north-1_abc',
    clientId: 'client123',
    hostedDomain: 'https://bet-ai-dev.auth.eu-north-1.amazoncognito.com',
    redirectPath: '/auth/callback',
  },
};

const json = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe('loadRuntimeConfig', () => {
  it('reads the file Terraform writes', async () => {
    const cfg = await loadRuntimeConfig({ fetchImpl: json(terraformConfig), env: {}, origin });
    expect(cfg.apiBaseUrl).toBe('https://api.example.test');
    expect(cfg.auth).toEqual({
      mode: 'cognito',
      region: 'eu-north-1',
      userPoolId: 'eu-north-1_abc',
      clientId: 'client123',
      hostedDomain: 'https://bet-ai-dev.auth.eu-north-1.amazoncognito.com',
      redirectUri: 'https://app.example.test/auth/callback',
      logoutUri: 'https://app.example.test/',
    });
  });

  it('falls back to the Vite variables on a 404', async () => {
    const cfg = await loadRuntimeConfig({
      fetchImpl: json({}, 404),
      origin,
      env: {
        VITE_AUTH_MODE: 'cognito',
        VITE_COGNITO_REGION: 'eu-north-1',
        VITE_COGNITO_USER_POOL_ID: 'eu-north-1_abc',
        VITE_COGNITO_CLIENT_ID: 'c1',
        VITE_COGNITO_DOMAIN: 'login.example.test',
      },
    });
    expect(cfg.auth).toMatchObject({ mode: 'cognito', clientId: 'c1', hostedDomain: 'https://login.example.test', redirectUri: `${origin}/auth/callback` });
  });

  it('is dev mode with no config at all, also when the server answers with a web page', async () => {
    const page = vi.fn(async () => new Response('<!doctype html>', { status: 200 }));
    expect((await loadRuntimeConfig({ fetchImpl: page, env: {}, origin })).auth).toEqual({ mode: 'dev' });
    const down = vi.fn(async () => Promise.reject(new TypeError('offline')));
    expect((await loadRuntimeConfig({ fetchImpl: down, env: { VITE_AUTH_MODE: 'dev' }, origin })).auth).toEqual({ mode: 'dev' });
  });

  it('marks cognito mode without a client id as broken instead of silently skipping sign-in', () => {
    expect(configFromEnv({ VITE_AUTH_MODE: 'cognito' }, origin)).toEqual({ mode: 'broken' });
  });

  it('needs a region and a pool id from that region, because the sign-in screens call the user pool API', () => {
    const base = { VITE_AUTH_MODE: 'cognito', VITE_COGNITO_CLIENT_ID: 'c1' };
    expect(configFromEnv({ ...base, VITE_COGNITO_REGION: 'eu-north-1' }, origin)).toEqual({ mode: 'broken' });
    expect(configFromEnv({ ...base, VITE_COGNITO_REGION: 'eu-north-1', VITE_COGNITO_USER_POOL_ID: 'us-east-1_abc' }, origin)).toEqual({ mode: 'broken' });
    expect(configFromEnv({ ...base, VITE_COGNITO_REGION: 'nowhere', VITE_COGNITO_USER_POOL_ID: 'nowhere_abc' }, origin)).toEqual({ mode: 'broken' });
  });

  it('works without a Hosted UI domain (only the old callback page needs it)', () => {
    const cfg = configFromEnv({ VITE_AUTH_MODE: 'cognito', VITE_COGNITO_CLIENT_ID: 'c1', VITE_COGNITO_REGION: 'eu-north-1', VITE_COGNITO_USER_POOL_ID: 'eu-north-1_abc' }, origin);
    expect(cfg).toMatchObject({ mode: 'cognito', hostedDomain: '', userPoolId: 'eu-north-1_abc' });
  });
});
