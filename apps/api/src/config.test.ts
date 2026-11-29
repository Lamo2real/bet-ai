import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

describe('config', () => {
  it('uses safe local defaults', () => {
    const c = loadConfig({});
    expect(c.port).toBe(4000);
    expect(c.authMode).toBe('dev');
    expect(c.webOrigin).toBe('http://localhost:5173');
    expect(c.pgliteDir).toBe('.data/pglite');
    expect(c.databaseUrl).toBeNull();
    expect(c.seedDemo).toBe(true);
  });

  it('refuses dev sign-in in production with a clear message', () => {
    expect(() => loadConfig({ NODE_ENV: 'production', AUTH_MODE: 'dev' })).toThrow(ConfigError);
    expect(() => loadConfig({ NODE_ENV: 'production', AUTH_MODE: 'dev' })).toThrow(/AUTH_MODE=dev/);
  });

  it('needs Cognito ids when AUTH_MODE=cognito', () => {
    expect(() => loadConfig({ AUTH_MODE: 'cognito' })).toThrow(/COGNITO_USER_POOL_ID/);
    const c = loadConfig({ NODE_ENV: 'production', AUTH_MODE: 'cognito', COGNITO_USER_POOL_ID: 'eu-north-1_example', COGNITO_CLIENT_ID: 'exampleclient' });
    expect(c.cognito).toEqual({ userPoolId: 'eu-north-1_example', clientId: 'exampleclient' });
    expect(c.seedDemo).toBe(false);
  });

  it('reports invalid values in plain words', () => {
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/PORT/);
  });
});
