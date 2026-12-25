/**
 * The AI analyst (ADR 0020). A person asks for a plain-words read of one pick, or asks a question
 * about it. The answer comes back later, so a new request is read again every 2 seconds while it
 * is PENDING, for as long as the server waits for it (3 minutes, JOB_TIMEOUT in ai_analyst.py). The AI writes words only: nothing here can place a bet.
 *
 * The administrator's key calls go to a separate function (`/v1/admin/ai-keys`, not in
 * openapi.json), the same way as the identity calls in admin.ts. A key is never read back.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, call, callWithBody, rawCall } from './client';
import type { components } from './generated/schema';

type S = components['schemas'];
export type Analysis = S['Analysis'];
export type AnalysisFact = S['AnalysisFact'];
export type AnalysisKind = S['AnalysisRequest']['kind'];
export type AiUsage = S['AiUsageToday'];
export type AiLimits = S['AiLimitsView'];
export type AiLimitsPatch = S['AiLimitsPatch'];
export type AiProviderKey = S['AiProviderInfo']['key'];

export const AI_POLL_MS = 2_000;
/** Matches the server's JOB_TIMEOUT (3 minutes) plus a little, so a slow answer is never given up early. */
export const AI_POLL_FOR_MS = 190_000;
export const QUESTION_MAX = 500;

export const aiKeys = {
  all: ['ai'] as const,
  usage: ['ai', 'usage'] as const,
  list: (recId: string) => ['ai', 'analyses', recId] as const,
  one: (recId: string, id: string) => ['ai', 'analysis', recId, id] as const,
  limits: ['ai', 'limits'] as const,
  keys: ['ai', 'keys'] as const,
};

export function useAiUsage() {
  return useQuery({
    queryKey: aiKeys.usage,
    queryFn: ({ signal }) => callWithBody(() => api.GET('/v1/ai/usage', { signal })),
  });
}

/** The latest reads and answers for one pick, newest first. */
export function useAnalyses(recId: string | undefined) {
  return useQuery({
    queryKey: aiKeys.list(recId ?? ''),
    enabled: Boolean(recId),
    queryFn: async ({ signal }) =>
      (
        await callWithBody(() =>
          api.GET('/v1/recommendations/{id}/analysis', { params: { path: { id: recId ?? '' } }, signal }),
        )
      ).analyses,
  });
}

/** True while an answer is still being written and has not waited longer than {@link AI_POLL_FOR_MS}. */
export function stillWriting(a: Pick<Analysis, 'status' | 'createdAtUtc'>, now = Date.now()): boolean {
  return a.status === 'PENDING' && now - Date.parse(a.createdAtUtc) < AI_POLL_FOR_MS;
}

/** One answer. Read again every 2 s while it is still being written. */
export function useAnalysis(recId: string, id: string | null, initial?: Analysis) {
  const seed = initial && initial.id === id ? initial : undefined;
  return useQuery({
    queryKey: aiKeys.one(recId, id ?? ''),
    enabled: Boolean(id),
    initialData: seed,
    // A row that was still PENDING in the list may be finished by now: count it as old, so it is read at once.
    initialDataUpdatedAt: seed?.status === 'PENDING' ? 0 : undefined,
    queryFn: ({ signal }) =>
      callWithBody(() =>
        api.GET('/v1/recommendations/{id}/analysis/{analysis_id}', {
          params: { path: { id: recId, analysis_id: id ?? '' } },
          signal,
        }),
      ),
    refetchInterval: (q) => (q.state.data && stillWriting(q.state.data) ? AI_POLL_MS : false),
  });
}

export function useAskAi(recId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { kind: AnalysisKind; question?: string }) =>
      callWithBody(() =>
        api.POST('/v1/recommendations/{id}/analysis', { params: { path: { id: recId } }, body }),
      ),
    onSuccess: (a) => {
      qc.setQueryData(aiKeys.one(recId, a.id), a);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: aiKeys.usage });
      void qc.invalidateQueries({ queryKey: aiKeys.list(recId) });
    },
  });
}

// ---------- Administrator ----------

export function useAiLimits() {
  return useQuery({
    queryKey: aiKeys.limits,
    queryFn: ({ signal }) => callWithBody(() => api.GET('/v1/admin/ai/limits', { signal })),
  });
}

export function useChangeAiLimits() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: AiLimitsPatch) => call(() => api.PATCH('/v1/admin/ai/limits', { body })),
    onSettled: () => qc.invalidateQueries({ queryKey: aiKeys.limits }),
  });
}

/** What the AI keys function says about one key. Never the key itself. */
export interface AiKeyStatus {
  provider: AiProviderKey;
  set: boolean;
  last4: string | null;
  updatedAtUtc: string | null;
}

const KEYS = '/v1/admin/ai-keys';
const SLUG: Record<AiProviderKey, string> = { ANTHROPIC: 'anthropic', OPENAI: 'openai' };

export function useAiKeys() {
  return useQuery({
    queryKey: aiKeys.keys,
    queryFn: async () => (await rawCall<{ keys: AiKeyStatus[] }>('GET', KEYS)).keys,
  });
}

export function useSaveAiKey() {
  const qc = useQueryClient();
  return useMutation({
    // The key is the mutation input: drop it from the cache as soon as the call ends.
    gcTime: 0,
    mutationFn: ({ provider, key }: { provider: AiProviderKey; key: string }) =>
      rawCall<AiKeyStatus>('POST', `${KEYS}/${SLUG[provider]}`, { key }),
    onSettled: () => qc.invalidateQueries({ queryKey: aiKeys.keys }),
  });
}

export function useClearAiKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (provider: AiProviderKey) => rawCall<AiKeyStatus>('DELETE', `${KEYS}/${SLUG[provider]}`),
    onSettled: () => qc.invalidateQueries({ queryKey: aiKeys.keys }),
  });
}
