/**
 * App constants from GET /v1/meta: safe default settings, strategy registry, bet types, positions
 * and the "are you sure?" rules for risky settings.
 *
 * The web app does not copy these lists from backend code. It loads them once through TanStack
 * Query and keeps them for the whole session (they never change while the app is open).
 *
 * - `useMetaState()`  loading, error and retry state, for the few screens that need the data.
 * - `useMeta()`       the data itself; throws when called before it is ready, so call it only
 *                     below a screen that already waited for `useMetaState().meta`.
 * - `getMeta()`       the same data for plain functions that run outside React (the settings
 *                     tree, danger checks). The provider fills it before any child renders.
 */
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuthReady } from '../auth/AuthProvider';
import { api, callWithBody } from './client';
import type { Meta } from './types';

export const metaQueryKey = ['meta'] as const;

export function useMetaQuery() {
  // Wait for sign-in: the API refuses calls without a token.
  const ready = useAuthReady();
  return useQuery({
    enabled: ready,
    queryKey: metaQueryKey,
    queryFn: ({ signal }) => callWithBody(() => api.GET('/v1/meta', { signal })),
    staleTime: Infinity,
    gcTime: Infinity,
  });
}

let current: Meta | null = null;

/** Fills the store read by {@link getMeta}. The provider calls it; tests may call it directly. */
export function setMeta(meta: Meta | null): void {
  current = meta;
}

/** True once the app constants are loaded, so callers can check instead of catching getMeta's error. */
export function isMetaLoaded(): boolean {
  return current !== null;
}

export function getMeta(): Meta {
  if (!current) throw new Error('The app constants are not loaded yet.');
  return current;
}

export interface MetaState {
  meta: Meta | undefined;
  isPending: boolean;
  isFetching: boolean;
  error: unknown;
  refetch: () => void;
}

const MetaContext = createContext<MetaState | null>(null);

export function MetaProvider({ children }: { children: ReactNode }) {
  const q = useMetaQuery();
  // Idempotent: the same object is stored on every render, and it is set before children render.
  if (q.data) setMeta(q.data);
  const value = useMemo<MetaState>(
    () => ({
      meta: q.data,
      isPending: q.isPending,
      isFetching: q.isFetching,
      error: q.error,
      refetch: () => void q.refetch(),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [q.data, q.isPending, q.isFetching, q.error],
  );
  return <MetaContext.Provider value={value}>{children}</MetaContext.Provider>;
}

export function useMetaState(): MetaState {
  const ctx = useContext(MetaContext);
  if (!ctx) throw new Error('useMetaState must be used inside <MetaProvider>');
  return ctx;
}

export function useMeta(): Meta {
  const { meta } = useMetaState();
  if (!meta) throw new Error('useMeta was called before the app constants loaded.');
  return meta;
}
