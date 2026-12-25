import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '../api/hooks';
import { DEMO_CHECK_MS, DEMO_RETRY_MS, useDemoRefresh } from './useDemoRefresh';

describe('useDemoRefresh', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function start(...answers: (string | Error)[]) {
    const fetchMock = vi.fn(async () => {
      const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
      if (answer instanceof Error) throw answer;
      return new Response(JSON.stringify({ status: answer }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    return { fetchMock, invalidate, ...renderHook(() => useDemoRefresh(), { wrapper }) };
  }
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('reads the pages again only when something changed, and asks on until nothing is left', async () => {
    const { invalidate, fetchMock } = start('UPDATED', 'UPDATED', 'FRESH');
    await pass(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.betsAll });
    const calls = invalidate.mock.calls.length;
    await pass(DEMO_CHECK_MS);
    expect(invalidate).toHaveBeenCalledTimes(calls);
  });

  it('tries again while the server is busy or waking up, a few times', async () => {
    const { fetchMock } = start(new TypeError('network'));
    await pass(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await pass(DEMO_RETRY_MS * 10);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('never asks again without DEMO data, or after leaving', async () => {
    const off = start('OFF');
    await pass(DEMO_CHECK_MS * 3);
    expect(off.fetchMock).toHaveBeenCalledTimes(1);
    const left = start('FRESH');
    await pass(0);
    left.unmount();
    await pass(DEMO_CHECK_MS * 3);
    expect(left.fetchMock).toHaveBeenCalledTimes(1);
  });
});
