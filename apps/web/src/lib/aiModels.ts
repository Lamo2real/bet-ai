/**
 * The AI analyst models the backend knows (GET /v1/meta aiModels). The list is never copied
 * into the web app: it always comes from meta, so a new model needs only a backend change.
 */
import { getMeta } from '../api/meta';
import type { Meta } from '../api/types';

export type AiModelInfo = Meta['aiModels'][number];
export type AiProviderInfo = Meta['aiProviders'][number];

/** Display name for a model id, or the id itself when meta is not loaded or the id is unknown. */
export function aiModelName(id: string | null | undefined): string {
  if (!id) return 'Off';
  try {
    return getMeta().aiModels.find((m) => m.id === id)?.displayName ?? id;
  } catch {
    return id;
  }
}

/** Models grouped by provider, in the provider order from meta. Legacy models come last. */
export function aiModelGroups(meta: Pick<Meta, 'aiModels' | 'aiProviders'>): { provider: AiProviderInfo; models: AiModelInfo[] }[] {
  return meta.aiProviders.map((provider) => ({
    provider,
    models: meta.aiModels
      .filter((m) => m.provider === provider.key)
      .sort((a, b) => Number(a.legacy) - Number(b.legacy)),
  }));
}

/** True when the id is one of the models in GET /v1/meta. */
export function isKnownAiModel(id: string): boolean {
  try {
    return getMeta().aiModels.some((m) => m.id === id);
  } catch {
    return false;
  }
}
