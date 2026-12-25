import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useDeletePersonNotification } from './admin';

afterEach(() => vi.unstubAllGlobals());

describe('useDeletePersonNotification', () => {
  it('a 204 answer is a success, not "that did not work"', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useDeletePersonNotification('u1'), { wrapper });
    result.current.mutate('n1');
    await waitFor(() => expect(result.current.isPending || result.current.isIdle).toBe(false));
    expect(result.current.error).toBeNull();
    expect(result.current.isSuccess).toBe(true);
  });
});
