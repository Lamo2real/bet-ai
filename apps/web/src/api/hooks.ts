/**
 * TanStack Query hooks, one per endpoint in docs/ARCHITECTURE.md section 4.
 * Pages use these; they never call fetch directly.
 */
import { useAuthReady } from '../auth/AuthProvider';
import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api, callWithBody } from './client';
import type {
  AcceptRecommendationRequest,
  BetIntent,
  BetIntentState,
  ExecutionMode,
  Overview,
  RecommendationFilter,
  RejectRecommendationRequest,
  Settings,
} from './types';

export const queryKeys = {
  overview: ['overview'] as const,
  recommendations: (filter?: RecommendationFilter) => ['recommendations', filter ?? {}] as const,
  recommendationsAll: ['recommendations'] as const,
  recommendation: (id: string) => ['recommendation', id] as const,
  bets: (filter?: BetsFilter) => ['bets', filter ?? {}] as const,
  betsAll: ['bets'] as const,
  bet: (id: string) => ['bet', id] as const,
  fixtures: ['fixtures'] as const,
  accounts: ['accounts'] as const,
  performance: ['performance'] as const,
  notifications: ['notifications'] as const,
  settings: ['settings'] as const,
  me: ['me'] as const,
  systemHealth: ['system-health'] as const,
};

export interface BetsFilter {
  mode?: ExecutionMode;
  state?: BetIntentState;
}

/** Drops empty values so they never reach the query string. */
function compact<T extends object>(filter: T | undefined): T | undefined {
  if (!filter) return undefined;
  return Object.fromEntries(Object.entries(filter).filter(([, v]) => v !== undefined && v !== null && v !== '')) as T;
}

/** Who is signed in, and whether they are the administrator. */
export function useMe() {
  const ready = useAuthReady();
  return useQuery({
    queryKey: queryKeys.me,
    queryFn: ({ signal }) => callWithBody(() => api.GET('/v1/me', { signal })),
    enabled: ready,
    staleTime: 5 * 60_000,
  });
}

/**
 * Key and fetch function of every list a tab shows, shared by the hooks below and by the prefetch on
 * hover and idle (./prefetch.ts), so a prefetched answer is exactly the one the page reads. GET only.
 */
export const queries = {
  overview: () =>
    queryOptions({
      queryKey: queryKeys.overview,
      queryFn: ({ signal }) => callWithBody(() => api.GET('/v1/overview', { signal })),
    }),
  recommendations: (filter?: RecommendationFilter) =>
    queryOptions({
      queryKey: queryKeys.recommendations(filter),
      queryFn: async ({ signal }) =>
        (await callWithBody(() => api.GET('/v1/recommendations', { params: { query: compact(filter) }, signal })))
          .recommendations,
    }),
  bets: (filter?: BetsFilter) =>
    queryOptions({
      queryKey: queryKeys.bets(filter),
      queryFn: async ({ signal }) =>
        (await callWithBody(() => api.GET('/v1/bets', { params: { query: compact(filter) }, signal }))).bets,
    }),
  fixtures: () =>
    queryOptions({
      queryKey: queryKeys.fixtures,
      queryFn: ({ signal }) => callWithBody(() => api.GET('/v1/fixtures', { signal })),
    }),
  accounts: () =>
    queryOptions({
      queryKey: queryKeys.accounts,
      queryFn: async ({ signal }) => (await callWithBody(() => api.GET('/v1/accounts', { signal }))).accounts,
    }),
  performance: () =>
    queryOptions({
      queryKey: queryKeys.performance,
      queryFn: ({ signal }) => callWithBody(() => api.GET('/v1/performance', { signal })),
    }),
  settings: () =>
    queryOptions({
      queryKey: queryKeys.settings,
      queryFn: ({ signal }) => callWithBody(() => api.GET('/v1/settings', { signal })),
      staleTime: 5 * 60_000,
    }),
  systemHealth: () =>
    queryOptions({
      queryKey: queryKeys.systemHealth,
      queryFn: ({ signal }) => callWithBody(() => api.GET('/v1/system/health', { signal })),
    }),
};

export function useOverview() {
  return useQuery({ ...queries.overview(), refetchInterval: 60_000 });
}

export function useRecommendations(filter?: RecommendationFilter) {
  return useQuery({ ...queries.recommendations(filter), refetchInterval: 30_000 });
}

export function useRecommendation(id: string | undefined) {
  return useQuery({
    queryKey: queryKeys.recommendation(id ?? ''),
    queryFn: ({ signal }) =>
      callWithBody(() => api.GET('/v1/recommendations/{id}', { params: { path: { id: id ?? '' } }, signal })),
    enabled: Boolean(id),
  });
}

/** How often a bet that is still being sent is read again, and for how long after its last change. */
export const SENDING_POLL_MS = 2_000;
export const SENDING_POLL_FOR_MS = 3 * 60_000;

/**
 * True while a bet is still being sent (SUBMISSION_PENDING) and changed recently. On AWS the bet is
 * placed by a separate worker a moment after ACCEPT BET answers, so the app reads it again until it
 * moves on. After a few minutes it stops: reconciliation decides, and My bets shows it on the next visit.
 */
export function isStillSending(bet: Pick<BetIntent, 'state' | 'updatedAtUtc'>, now = Date.now()): boolean {
  if (bet.state !== 'SUBMISSION_PENDING') return false;
  const changed = Date.parse(bet.updatedAtUtc);
  return Number.isFinite(changed) && now - changed < SENDING_POLL_FOR_MS;
}

export function useBets(filter?: BetsFilter) {
  return useQuery({
    ...queries.bets(filter),
    refetchInterval: (query) => (query.state.data?.some((b) => isStillSending(b)) ? SENDING_POLL_MS : false),
  });
}

export function useBet(id: string | undefined) {
  return useQuery({
    queryKey: queryKeys.bet(id ?? ''),
    queryFn: ({ signal }) => callWithBody(() => api.GET('/v1/bets/{id}', { params: { path: { id: id ?? '' } }, signal })),
    enabled: Boolean(id),
    refetchInterval: (query) => (query.state.data && isStillSending(query.state.data) ? SENDING_POLL_MS : false),
  });
}

export function useFixtures() {
  return useQuery({ ...queries.fixtures(), refetchInterval: 60_000 });
}

export function useAccounts() {
  return useQuery(queries.accounts());
}

export function usePerformance() {
  return useQuery(queries.performance());
}

export function useNotifications() {
  return useQuery({
    queryKey: queryKeys.notifications,
    queryFn: async ({ signal }) =>
      (await callWithBody(() => api.GET('/v1/notifications', { signal }))).notifications,
    refetchInterval: 60_000,
  });
}

export function useSettings() {
  // Also used by the appearance provider, which sits above the sign-in gate: wait for the token.
  const ready = useAuthReady();
  return useQuery({ ...queries.settings(), enabled: ready });
}

export function useSystemHealth() {
  return useQuery({ ...queries.systemHealth(), refetchInterval: 30_000 });
}

function invalidateBetting(qc: QueryClient, opts: { lists?: boolean } = {}) {
  const lists = opts.lists ?? true;
  return Promise.all([
    lists ? qc.invalidateQueries({ queryKey: queryKeys.recommendationsAll }) : Promise.resolve(),
    qc.invalidateQueries({ queryKey: ['recommendation'] }),
    qc.invalidateQueries({ queryKey: queryKeys.betsAll }),
    qc.invalidateQueries({ queryKey: queryKeys.overview }),
    qc.invalidateQueries({ queryKey: queryKeys.performance }),
    qc.invalidateQueries({ queryKey: queryKeys.notifications }),
  ]);
}

/**
 * Refetches the pick lists. Accepting a pick leaves the lists alone (see below) so the card, and
 * the "Paper bet placed" confirmation inside it, stay on screen; the card calls this when the
 * confirmation is closed.
 */
export function useRefreshRecommendations() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: queryKeys.recommendationsAll });
}

export function useAcceptRecommendation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: AcceptRecommendationRequest }) =>
      callWithBody(() => api.POST('/v1/recommendations/{id}/accept', { params: { path: { id } }, body })),
    // A lost answer is not a refusal, so an error here makes no fail sound. The sheet's "not placed"
    // steps do (lib/soundFeedback.ts).
    meta: { quietFailure: true },
    // The pick lists are NOT refetched here: an accepted pick drops out of the "waiting" list, which would
    // remove the card and its confirmation before the user has read it. See useRefreshRecommendations.
    onSettled: () => invalidateBetting(qc, { lists: false }),
  });
}

export function useRejectRecommendation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body, keepalive }: { id: string; body: RejectRecommendationRequest; keepalive?: boolean }) =>
      callWithBody(() =>
        api.POST('/v1/recommendations/{id}/reject', {
          params: { path: { id } },
          body,
          // The page is closing: ask the browser to finish the request after it is gone.
          ...(keepalive ? { fetch: (request: Request) => globalThis.fetch(request, { keepalive: true }) } : {}),
        }),
      ),
    onSettled: () => invalidateBetting(qc),
  });
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      callWithBody(() => api.POST('/v1/notifications/{id}/read', { params: { path: { id } } })),
    // Nothing on screen says that this failed, so nothing is heard either.
    meta: { quietFailure: true },
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: queryKeys.notifications });
      const prev = qc.getQueryData<{ id: string; read: boolean }[]>(queryKeys.notifications);
      if (prev) {
        qc.setQueryData(
          queryKeys.notifications,
          prev.map((n) => (n.id === id ? { ...n, read: true } : n)),
        );
      }
      return { prev };
    },
    onError: (_err, _id, ctx) => {
      if (ctx?.prev) qc.setQueryData(queryKeys.notifications, ctx.prev);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.notifications }),
  });
}

/** Recursive partial for settings patches. Arrays replace, objects merge. */
export type DeepPartial<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

export type SettingsPatch = DeepPartial<Settings>;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Same merge rule as the API: objects deep-merge, arrays and scalars replace. */
export function deepMerge<T>(base: T, patch: DeepPartial<T> | Record<string, unknown>): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) return (patch as T) ?? base;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    const cur = (base as Record<string, unknown>)[k];
    out[k] = isPlainObject(cur) && isPlainObject(v) ? deepMerge(cur, v) : v;
  }
  return out as T;
}

/** PATCH /v1/settings with an optimistic update, so appearance changes apply instantly. */
export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: SettingsPatch) =>
      callWithBody(() => api.PATCH('/v1/settings', { body: patch })),
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: queryKeys.settings });
      const prev = qc.getQueryData<Settings>(queryKeys.settings);
      if (prev) qc.setQueryData<Settings>(queryKeys.settings, deepMerge<Settings>(prev, patch));
      return { prev };
    },
    onError: (_err, _patch, ctx) => {
      if (ctx?.prev) qc.setQueryData(queryKeys.settings, ctx.prev);
    },
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.settings, data);
    },
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.settings }),
        qc.invalidateQueries({ queryKey: queryKeys.overview }),
      ]),
  });
}

/** POST /v1/stop. Optimistically flips the STOP BETTING indicator everywhere. */
export function useGlobalStop() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (stopped: boolean) =>
      callWithBody(() => api.POST('/v1/stop', { body: { stopped } })),
    onMutate: async (stopped) => {
      await Promise.all([
        qc.cancelQueries({ queryKey: queryKeys.settings }),
        qc.cancelQueries({ queryKey: queryKeys.overview }),
      ]);
      const prevSettings = qc.getQueryData<Settings>(queryKeys.settings);
      const prevOverview = qc.getQueryData<Overview>(queryKeys.overview);
      if (prevSettings) {
        qc.setQueryData<Settings>(queryKeys.settings, deepMerge<Settings>(prevSettings, { money: { globalStop: stopped } }));
      }
      if (prevOverview) qc.setQueryData<Overview>(queryKeys.overview, { ...prevOverview, globalStop: stopped });
      return { prevSettings, prevOverview };
    },
    onError: (_err, _stopped, ctx) => {
      if (ctx?.prevSettings) qc.setQueryData(queryKeys.settings, ctx.prevSettings);
      if (ctx?.prevOverview) qc.setQueryData(queryKeys.overview, ctx.prevOverview);
    },
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.settings }),
        qc.invalidateQueries({ queryKey: queryKeys.overview }),
      ]),
  });
}
