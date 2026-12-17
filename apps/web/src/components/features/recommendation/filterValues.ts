/**
 * The Picks filter values and how they map to the API filter. Pure and small on purpose: the Picks
 * page reads them from the address, and the prefetch (api/prefetch.ts) reads the same address on a
 * link, so pointing at a filtered Picks link fetches that filtered list, not the default one.
 */
import type { MarketType, RecommendationFilter, RecommendationStatus } from '../../../api/types';

/** Picks shows the picks waiting for you unless the person chooses another status. */
export const DEFAULT_STATUS: RecommendationStatus = 'AWAITING_USER';

export interface FilterValues {
  /** 'ALL' or a RecommendationStatus. */
  status: string;
  competition: string;
  bookmaker: string;
  strategy: string;
  market: string;
  minConfidence: string;
}

export const EMPTY_FILTERS: FilterValues = {
  status: DEFAULT_STATUS,
  competition: '',
  bookmaker: '',
  strategy: '',
  market: '',
  minConfidence: '',
};

export const FILTER_KEYS = Object.keys(EMPTY_FILTERS) as (keyof FilterValues)[];

/** The filter values in an address's search part (`?status=ACCEPTED`); missing keys keep their default. */
export function filtersFromParams(params: URLSearchParams): FilterValues {
  const v = { ...EMPTY_FILTERS };
  for (const k of FILTER_KEYS) {
    const p = params.get(k);
    if (p !== null) v[k] = p;
  }
  return v;
}

export function toApiFilter(v: FilterValues): RecommendationFilter {
  const f: RecommendationFilter = {};
  if (v.status && v.status !== 'ALL') f.status = v.status as RecommendationStatus;
  if (v.competition) f.competition = v.competition;
  if (v.bookmaker) f.bookmaker = v.bookmaker;
  if (v.strategy) f.strategy = v.strategy;
  if (v.market) f.market = v.market as MarketType;
  if (v.minConfidence) f.minConfidence = Number(v.minConfidence);
  return f;
}
