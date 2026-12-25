import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { demoBet, demoOverview, demoRecommendation } from '../components/features/testing/fixtures';
import { mockApi } from '../components/features/testing/render';
import { SENDING_POLL_FOR_MS, isStillSending, useAcceptRecommendation, queryKeys, useRecommendations, useRefreshRecommendations, useRejectRecommendation } from './hooks';

afterEach(() => vi.unstubAllGlobals());

function wrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

describe('pick lists and accepting', () => {
  it('unwraps the list envelope the server sends', async () => {
    mockApi({ 'GET /v1/recommendations': () => ({ body: { recommendations: [demoRecommendation()] } }) });
    const { result } = renderHook(() => useRecommendations(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toHaveLength(1);
  });

  it('does not refetch the pick lists after an accept, so the confirmation stays on screen', async () => {
    const api = mockApi({
      'GET /v1/recommendations': () => ({ body: { recommendations: [demoRecommendation()] } }),
      'GET /v1/overview': () => ({ body: demoOverview() }),
      'POST /v1/recommendations/rec-demo-1/accept': () => ({ body: { outcome: 'SUBMITTED', betIntent: demoBet() } }),
    });
    const { result } = renderHook(
      () => ({ list: useRecommendations(), accept: useAcceptRecommendation(), refresh: useRefreshRecommendations() }),
      { wrapper: wrapper() },
    );
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
    const listCalls = () => api.calls.filter((c) => c.method === 'GET' && c.path === '/v1/recommendations').length;
    expect(listCalls()).toBe(1);

    await act(async () => {
      await result.current.accept.mutateAsync({
        id: 'rec-demo-1',
        body: { idempotencyKey: 'k', seenOdds: '5.00', seenStake: { amount: '5.00', currency: 'EUR' } },
      });
    });
    expect(listCalls()).toBe(1);

    act(() => result.current.refresh());
    await waitFor(() => expect(listCalls()).toBe(2));
  });
});

describe('results after a decision', () => {
  it('marks the results as old, since they count the picks not taken', async () => {
    mockApi({ 'POST /v1/recommendations/rec-1/reject': () => ({ body: demoRecommendation({ status: 'REJECTED' }) }) });
    const client = new QueryClient();
    client.setQueryData(queryKeys.performance, {});
    const { result } = renderHook(() => useRejectRecommendation(), {
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await act(() => result.current.mutateAsync({ id: 'rec-1', body: { reason: 'OTHER', note: null } as never }));
    expect(client.getQueryState(queryKeys.performance)?.isInvalidated).toBe(true);
  });
});

describe('a bet that is still being sent', () => {
  it('is read again only while it is SUBMISSION_PENDING and changed recently', () => {
    const now = Date.parse('2026-12-14T12:00:00Z');
    const at = (msAgo: number) => new Date(now - msAgo).toISOString();
    expect(isStillSending({ state: 'SUBMISSION_PENDING', updatedAtUtc: at(1_000) }, now)).toBe(true);
    expect(isStillSending({ state: 'SUBMISSION_PENDING', updatedAtUtc: at(SENDING_POLL_FOR_MS + 1) }, now)).toBe(false);
    expect(isStillSending({ state: 'BOOKMAKER_ACCEPTED', updatedAtUtc: at(1_000) }, now)).toBe(false);
    expect(isStillSending({ state: 'SUBMISSION_UNKNOWN', updatedAtUtc: at(1_000) }, now)).toBe(false);
    expect(isStillSending({ state: 'SUBMISSION_PENDING', updatedAtUtc: 'not a time' }, now)).toBe(false);
  });
});
