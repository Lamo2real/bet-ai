import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, NETWORK_ERROR_MESSAGE, BAD_RESPONSE_MESSAGE, api, call, callWithBody, setAuthTokenProvider } from './client';

function respond(status: number, body: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }) {
  const fn = vi.fn(async (_req: Request) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
  setAuthTokenProvider(null);
});

describe('call', () => {
  it('returns the typed data of a successful call', async () => {
    const fn = respond(200, { recommendations: [] });
    await expect(callWithBody(() => api.GET('/v1/recommendations', { params: { query: { minConfidence: 60 } } }))).resolves.toEqual({
      recommendations: [],
    });
    const req = fn.mock.calls[0]![0];
    expect(new URL(req.url).pathname).toBe('/v1/recommendations');
    expect(new URL(req.url).searchParams.get('minConfidence')).toBe('60');
  });

  it('turns network failures into a plain message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    const err = await call(() => api.GET('/v1/overview')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiClientError);
    expect((err as ApiClientError).message).toBe(NETWORK_ERROR_MESSAGE);
    expect((err as ApiClientError).isNetwork).toBe(true);
  });

  it('uses the ApiError message from the server', async () => {
    respond(409, { error: { code: 'EXPIRED', message: 'This pick has expired. Nothing was placed.' } });
    const err = (await call(() => api.GET('/v1/overview')).catch((e: unknown) => e)) as ApiClientError;
    expect(err.message).toBe('This pick has expired. Nothing was placed.');
    expect(err.code).toBe('EXPIRED');
    expect(err.status).toBe(409);
  });

  it('treats a dev proxy 502 page as "server not running"', async () => {
    respond(502, '<html>Bad gateway</html>', { 'content-type': 'text/html' });
    const err = (await call(() => api.GET('/v1/overview')).catch((e: unknown) => e)) as ApiClientError;
    expect(err.message).toBe(NETWORK_ERROR_MESSAGE);
    expect(err.isNetwork).toBe(true);
  });

  it('falls back to a plain sentence for an error with no ApiError body', async () => {
    respond(404, '', {});
    const err = (await call(() => api.GET('/v1/overview')).catch((e: unknown) => e)) as ApiClientError;
    expect(err.code).toBe('HTTP_404');
    expect(err.message).toMatch(/couldn't find that/);
  });

  it('reports an answer that is not JSON as BAD_RESPONSE', async () => {
    respond(200, 'not json at all', { 'content-type': 'application/json' });
    const err = (await call(() => api.GET('/v1/overview')).catch((e: unknown) => e)) as ApiClientError;
    expect(err.code).toBe('BAD_RESPONSE');
    expect(err.message).toBe(BAD_RESPONSE_MESSAGE);
  });

  it('reports an empty answer as BAD_RESPONSE when a body is required', async () => {
    respond(200, '', {});
    const err = (await callWithBody(() => api.GET('/v1/overview')).catch((e: unknown) => e)) as ApiClientError;
    expect(err.code).toBe('BAD_RESPONSE');
  });

  it('sends a bearer token when an auth provider is registered', async () => {
    const fn = respond(200, { recommendations: [] });
    setAuthTokenProvider(() => 'abc');
    await call(() => api.GET('/v1/recommendations'));
    expect(fn.mock.calls[0]![0].headers.get('Authorization')).toBe('Bearer abc');
  });
});
