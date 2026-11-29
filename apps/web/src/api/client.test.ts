import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ApiClientError, BAD_RESPONSE_MESSAGE, NETWORK_ERROR_MESSAGE, apiRequest, buildUrl } from './client';
import { RecommendationList, PerformanceResponse } from './schemas';

function respond(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('apiRequest', () => {
  it('parses a valid response with the schema', async () => {
    respond(200, { ok: true });
    await expect(apiRequest('/v1/x', { schema: z.object({ ok: z.boolean() }) })).resolves.toEqual({ ok: true });
  });

  it('turns network failures into a plain message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    const err = await apiRequest('/v1/x', { schema: z.unknown() }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiClientError);
    expect((err as ApiClientError).message).toBe(NETWORK_ERROR_MESSAGE);
    expect((err as ApiClientError).isNetwork).toBe(true);
  });

  it('uses the ApiError message from the server', async () => {
    respond(409, { error: { code: 'EXPIRED', message: 'This pick has expired. Nothing was placed.' } });
    const err = (await apiRequest('/v1/x', { schema: z.unknown() }).catch((e: unknown) => e)) as ApiClientError;
    expect(err.message).toBe('This pick has expired. Nothing was placed.');
    expect(err.code).toBe('EXPIRED');
    expect(err.status).toBe(409);
  });

  it('treats a dev proxy 502 page as "server not running"', async () => {
    respond(502, '<html>Bad gateway</html>');
    const err = (await apiRequest('/v1/x', { schema: z.unknown() }).catch((e: unknown) => e)) as ApiClientError;
    expect(err.message).toBe(NETWORK_ERROR_MESSAGE);
  });

  it('rejects responses that do not match the contract', async () => {
    respond(200, { nope: 1 });
    const err = (await apiRequest('/v1/x', { schema: z.object({ ok: z.boolean() }) }).catch((e: unknown) => e)) as ApiClientError;
    expect(err.code).toBe('BAD_RESPONSE');
    expect(err.message).toBe(BAD_RESPONSE_MESSAGE);
  });

  it('builds query strings and skips empty values', () => {
    expect(buildUrl('/v1/recommendations', { status: 'AWAITING_USER', market: undefined, minConfidence: 60, q: '' })).toBe(
      '/v1/recommendations?status=AWAITING_USER&minConfidence=60',
    );
  });
});

describe('local schemas', () => {
  it('list endpoints accept a bare array or an envelope', () => {
    expect(RecommendationList.parse([])).toEqual([]);
    expect(RecommendationList.parse({ recommendations: [] })).toEqual([]);
  });

  it('performance shape', () => {
    const ok = PerformanceResponse.safeParse({
      strategies: [],
      calibration: [{ bucket: '20 to 30%', predicted: '0.25', observed: null, count: 0 }],
    });
    expect(ok.success).toBe(true);
  });
});
