/**
 * TanStack Query hooks, one per endpoint in docs/ARCHITECTURE.md section 4.
 * Pages use these; they never call fetch directly.
 */
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  AcceptOutcome,
  BetIntent,
  HealthReport,
  Overview,
  Recommendation,
  Settings,
  type AcceptRecommendationRequest,
  type RecommendationFilter,
  type RejectRecommendationRequest,
} from '@bet-ai/core';
import { apiRequest } from './client';
import {
  AccountList,
  AnyResponse,
  BetList,
  FixturesResponse,
  NotificationList,
  PerformanceResponse,
  RecommendationList,
  StopResponse,
  type SettingsSection,
} from './schemas';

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
  systemHealth: ['system-health'] as const,
};

export interface BetsFilter {
  mode?: 'PAPER' | 'LIVE';
  state?: string;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export function useOverview() {
  return useQuery({
    queryKey: queryKeys.overview,
    queryFn: ({ signal }) => apiRequest('/v1/overview', { schema: Overview, signal }),
    refetchInterval: 60_000,
  });
}

export function useRecommendations(filter?: RecommendationFilter) {
  return useQuery({
    queryKey: queryKeys.recommendations(filter),
    queryFn: ({ signal }) =>
      apiRequest('/v1/recommendations', {
        schema: RecommendationList,
        query: filter ? { ...filter } : undefined,
        signal,
      }),
    refetchInterval: 30_000,
  });
}

export function useRecommendation(id: string | undefined) {
  return useQuery({
    queryKey: queryKeys.recommendation(id ?? ''),
    queryFn: ({ signal }) => apiRequest(`/v1/recommendations/${encodeURIComponent(id ?? '')}`, { schema: Recommendation, signal }),
    enabled: Boolean(id),
  });
}

export function useBets(filter?: BetsFilter) {
  return useQuery({
    queryKey: queryKeys.bets(filter),
    queryFn: ({ signal }) => apiRequest('/v1/bets', { schema: BetList, query: filter ? { ...filter } : undefined, signal }),
  });
}

export function useBet(id: string | undefined) {
  return useQuery({
    queryKey: queryKeys.bet(id ?? ''),
    queryFn: ({ signal }) => apiRequest(`/v1/bets/${encodeURIComponent(id ?? '')}`, { schema: BetIntent, signal }),
    enabled: Boolean(id),
  });
}

export function useFixtures() {
  return useQuery({
    queryKey: queryKeys.fixtures,
    queryFn: ({ signal }) => apiRequest('/v1/fixtures', { schema: FixturesResponse, signal }),
    refetchInterval: 60_000,
  });
}

export function useAccounts() {
  return useQuery({
    queryKey: queryKeys.accounts,
    queryFn: ({ signal }) => apiRequest('/v1/accounts', { schema: AccountList, signal }),
  });
}

export function usePerformance() {
  return useQuery({
    queryKey: queryKeys.performance,
    queryFn: ({ signal }) => apiRequest('/v1/performance', { schema: PerformanceResponse, signal }),
  });
}

export function useNotifications() {
  return useQuery({
    queryKey: queryKeys.notifications,
    queryFn: ({ signal }) => apiRequest('/v1/notifications', { schema: NotificationList, signal }),
    refetchInterval: 60_000,
  });
}

export function useSettings() {
  return useQuery({
    queryKey: queryKeys.settings,
    queryFn: ({ signal }) => apiRequest('/v1/settings', { schema: Settings, signal }),
    staleTime: 5 * 60_000,
  });
}

export function useSystemHealth() {
  return useQuery({
    queryKey: queryKeys.systemHealth,
    queryFn: ({ signal }) => apiRequest('/v1/system/health', { schema: HealthReport, signal }),
    refetchInterval: 30_000,
  });
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

function invalidateBetting(qc: QueryClient) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: queryKeys.recommendationsAll }),
    qc.invalidateQueries({ queryKey: ['recommendation'] }),
    qc.invalidateQueries({ queryKey: queryKeys.betsAll }),
    qc.invalidateQueries({ queryKey: queryKeys.overview }),
    qc.invalidateQueries({ queryKey: queryKeys.notifications }),
  ]);
}

export function useAcceptRecommendation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: AcceptRecommendationRequest }) =>
      apiRequest(`/v1/recommendations/${encodeURIComponent(id)}/accept`, {
        method: 'POST',
        body,
        schema: AcceptOutcome,
      }),
    onSettled: () => invalidateBetting(qc),
  });
}

export function useRejectRecommendation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: RejectRecommendationRequest }) =>
      apiRequest(`/v1/recommendations/${encodeURIComponent(id)}/reject`, {
        method: 'POST',
        body,
        schema: AnyResponse,
      }),
    onSettled: () => invalidateBetting(qc),
  });
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest(`/v1/notifications/${encodeURIComponent(id)}/read`, { method: 'POST', schema: AnyResponse }),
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
      apiRequest('/v1/settings', { method: 'PATCH', body: patch, schema: Settings }),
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

export function useResetSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (section: SettingsSection) =>
      apiRequest('/v1/settings/reset', { method: 'POST', body: { section }, schema: Settings }),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.settings, data);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.settings }),
  });
}

/** POST /v1/stop. Optimistically flips the STOP BETTING indicator everywhere. */
export function useGlobalStop() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (stopped: boolean) =>
      apiRequest('/v1/stop', { method: 'POST', body: { stopped }, schema: StopResponse }),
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
