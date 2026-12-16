import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { ApiClientError, NETWORK_ERROR_MESSAGE, api, call, callWithBody } from './client';
import {
  WAKE_GAVE_UP_MESSAGE,
  WAKING_DESCRIPTION,
  WAKING_TITLE,
  fetchWhileWaking,
  isServerWaking,
  isWakingResponse,
  resetServerWaking,
} from './waking';
import { ServerWakingNotice } from '../app/ServerWakingNotice';
import { ToastProvider } from '../components/ui/Toast';
import { createQueryClient } from '../app/App';

const WAKING_BODY = { error: { code: 'DATABASE_WAKING', message: 'The server is waking up after a quiet spell.' } };

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

/** A fetch that answers from `answers` in order (the last one repeats). */
function answers(...list: (() => Response | Promise<Response>)[]) {
  const fn = vi.fn(async (_req: Request) => (list[Math.min(fn.mock.calls.length - 1, list.length - 1)] as () => Response)());
  vi.stubGlobal('fetch', fn);
  return fn;
}

const waking = () => json(503, WAKING_BODY, { 'retry-after': '5' });
const ok = () => json(200, { bets: [] });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetServerWaking();
});

describe('GET while the server wakes up', () => {
  it('waits and tries again until the server answers, and says so while it waits', async () => {
    const fn = answers(waking, waking, ok);
    const pending = callWithBody(() => api.GET('/v1/bets'));
    await vi.advanceTimersByTimeAsync(0);
    expect(isServerWaking()).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(pending).resolves.toEqual({ bets: [] });
    expect(fn).toHaveBeenCalledTimes(3);
    expect(isServerWaking()).toBe(false);
  });

  it('treats the gateway answers (503, 504 and a bare 500) as waking, but not our own 500', async () => {
    expect(await isWakingResponse(json(500, { message: 'Internal Server Error' }))).toBe(true);
    expect(await isWakingResponse(json(503, { message: 'Service Unavailable' }))).toBe(true);
    expect(await isWakingResponse(new Response('', { status: 504 }))).toBe(true);
    expect(await isWakingResponse(waking())).toBe(true);
    expect(await isWakingResponse(json(500, { error: { code: 'INTERNAL_ERROR', message: 'x' } }))).toBe(false);
    expect(await isWakingResponse(json(503, { error: { code: 'NOT_DEPLOYED', message: 'x' } }))).toBe(false);
    expect(await isWakingResponse(json(502, { message: 'Bad Gateway' }))).toBe(false);
    expect(await isWakingResponse(json(404, { error: { code: 'NOT_FOUND', message: 'x' } }))).toBe(false);
  });

  it('retries the gateway 500 that a Lambda timeout gives', async () => {
    const fn = answers(() => json(500, { message: 'Internal Server Error' }), ok);
    const pending = callWithBody(() => api.GET('/v1/bets'));
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(pending).resolves.toEqual({ bets: [] });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('gives up after about 45 seconds with the normal error, marked so nothing repeats it', async () => {
    const fn = answers(waking);
    const pending = call(() => api.GET('/v1/bets')).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(60_000);
    const err = (await pending) as ApiClientError;
    expect(err).toBeInstanceOf(ApiClientError);
    expect(err.message).toBe(WAKE_GAVE_UP_MESSAGE);
    expect(err.code).toBe('DATABASE_WAKING');
    expect(err.wakeTimedOut).toBe(true);
    expect(fn.mock.calls.length).toBeGreaterThanOrEqual(8);
    expect(fn.mock.calls.length).toBeLessThanOrEqual(10);
    expect(isServerWaking()).toBe(false);
    // TanStack Query does not add its own retries on top.
    const retry = createQueryClient().getDefaultOptions().queries?.retry as (n: number, e: unknown) => boolean;
    expect(retry(0, err)).toBe(false);
    expect(retry(0, new ApiClientError('x', { status: 500, code: 'INTERNAL_ERROR' }))).toBe(true);
  });

  it('stops a repeat that is still running when the 45 seconds are up, so the wait never runs longer', async () => {
    // The first answer says "waking"; every repeat hangs like a slow Lambda (no answer for 25 s).
    let aborted = 0;
    const send = vi.fn<(r: Request) => Promise<Response>>().mockImplementationOnce(async () => waking());
    send.mockImplementation(
      (r: Request) =>
        new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => resolve(waking()), 25_000);
          r.signal.addEventListener('abort', () => {
            aborted += 1;
            clearTimeout(timer);
            reject(new DOMException('stopped', 'AbortError'));
          });
        }),
    );
    const start = Date.now();
    let settledAt = 0;
    const pending = fetchWhileWaking(new Request('http://localhost/v1/bets'), send).then((r) => {
      settledAt = Date.now();
      return r;
    });
    await vi.advanceTimersByTimeAsync(80_000);
    const response = await pending;
    expect(response.status).toBe(503);
    expect(settledAt - start).toBeLessThanOrEqual(45_000);
    expect(aborted).toBe(1);
    expect(isServerWaking()).toBe(false);
  });

  it('gives up with the normal error when the last repeat is stopped at the window end', async () => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (r: Request) => {
        calls += 1;
        if (calls < 3) return waking();
        return new Promise<Response>((_resolve, reject) => {
          r.signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')));
        });
      }),
    );
    const pending = call(() => api.GET('/v1/bets')).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(46_000);
    const err = (await pending) as ApiClientError;
    expect(err).toBeInstanceOf(ApiClientError);
    expect(err.message).toBe(WAKE_GAVE_UP_MESSAGE);
    expect(err.wakeTimedOut).toBe(true);
    expect(calls).toBe(3);
  });

  it('shows a refused connection at once (server not running, offline), with no waiting', async () => {
    const fn = vi.fn(async () => Promise.reject(new TypeError('Failed to fetch')));
    vi.stubGlobal('fetch', fn);
    const err = (await call(() => api.GET('/v1/bets')).catch((e: unknown) => e)) as ApiClientError;
    expect(err.message).toBe(NETWORK_ERROR_MESSAGE);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(isServerWaking()).toBe(false);
  });

  it('retries a network failure that took long (a timeout)', async () => {
    let clock = 0;
    const send = vi
      .fn<(r: Request) => Promise<Response>>()
      .mockImplementationOnce(async () => {
        clock += 30_000;
        throw new TypeError('Failed to fetch');
      })
      .mockImplementation(async () => ok());
    const pending = fetchWhileWaking(new Request('http://localhost/v1/bets'), send, { now: () => clock });
    await vi.advanceTimersByTimeAsync(3_000);
    expect((await pending).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('stops waiting when the page no longer needs the answer', async () => {
    answers(waking);
    const controller = new AbortController();
    const pending = fetchWhileWaking(new Request('http://localhost/v1/bets', { signal: controller.signal }), (r) =>
      globalThis.fetch(r),
    ).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    const err = await pending;
    expect(err).toBeInstanceOf(DOMException);
    expect((err as DOMException).name).toBe('AbortError');
    expect(isServerWaking()).toBe(false);
  });
});

describe('writes are never repeated', () => {
  it('ACCEPT BET is sent once, even when the server is waking', async () => {
    const fn = answers(waking, ok);
    const err = (await call(() =>
      api.POST('/v1/recommendations/{id}/accept', {
        params: { path: { id: 'rec-demo-1' } },
        body: { idempotencyKey: '11111111-1111-4111-8111-111111111111', seenOdds: '2.10', seenStake: { amount: '10.00', currency: 'EUR' } },
      }),
    ).catch((e: unknown) => e)) as ApiClientError;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(err.code).toBe('DATABASE_WAKING');
    expect(err.wakeTimedOut).toBe(false);
    expect(isServerWaking()).toBe(false);
  });

  it("DON'T BET is sent once", async () => {
    const fn = answers(waking, ok);
    await call(() => api.POST('/v1/recommendations/{id}/reject', { params: { path: { id: 'rec-demo-1' } }, body: {} })).catch(() => null);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('a settings change is sent once', async () => {
    const fn = answers(waking, ok);
    await call(() => api.PATCH('/v1/settings', { body: {} as never })).catch(() => null);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('the waking notice', () => {
  it('says in plain words what is happening while a page waits, and goes away after', async () => {
    answers(waking, ok);
    render(
      <ToastProvider>
        <ServerWakingNotice />
      </ToastProvider>,
    );
    expect(screen.queryByText(WAKING_TITLE)).toBeNull();
    const pending = callWithBody(() => api.GET('/v1/bets'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText('Waking up the server.')).toBeInTheDocument();
    expect(screen.getByText(WAKING_DESCRIPTION)).toBeInTheDocument();
    expect(WAKING_DESCRIPTION).toMatch(/^This takes about 15 seconds\./);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await pending;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(screen.queryByText(WAKING_TITLE)).toBeNull();
  });
});
