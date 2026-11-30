import { Writable } from 'node:stream';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { REDACT_PATHS } from './app.js';
import { freshDb, testApp, type TestApp } from './test/helpers.js';

let t: TestApp | null = null;
afterEach(async () => {
  await t?.close();
  t = null;
});

describe('hardening', () => {
  it('sends security headers (helmet)', async () => {
    t = await testApp(await freshDb());
    const res = await t.app.inject({ method: 'GET', url: '/v1/health' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBeDefined();
    expect(res.headers['content-security-policy']).toBeDefined();
  });

  it('rejects bodies over the size limit with a plain 413', async () => {
    t = await testApp(await freshDb());
    const res = await t.app.inject({
      method: 'PATCH',
      url: '/v1/settings',
      payload: { picks: { note: 'x'.repeat(100 * 1024) } },
    });
    expect(res.statusCode).toBe(413);
    expect(JSON.parse(res.body).error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('applies the global rate limit', async () => {
    t = await testApp(await freshDb(), { rateLimits: { global: 3 } });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await t.app.inject({ method: 'GET', url: '/v1/health' })).statusCode);
    expect(codes).toContain(429);
  });

  it('redacts tokens, cookies and secrets from log lines', () => {
    let out = '';
    const sink = new Writable({
      write(chunk, _enc, cb) {
        out += chunk.toString();
        cb();
      },
    });
    const log = pino({ redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } }, sink);
    log.info(
      {
        req: { headers: { authorization: 'Bearer SECRET-TOKEN-1', cookie: 'sid=SECRET-COOKIE-2' } },
        body: { password: 'SECRET-PW-3', token: 'SECRET-TOKEN-4', apiKey: 'SECRET-KEY-5' },
      },
      'request',
    );
    expect(out).not.toMatch(/SECRET-/);
    expect(out).toContain('[REDACTED]');
  });
});
