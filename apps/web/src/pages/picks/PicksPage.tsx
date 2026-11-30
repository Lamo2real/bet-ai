import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Inbox, SlidersHorizontal } from 'lucide-react';
import { useRecommendations } from '../../api/hooks';
import { useViewport } from '../../app/useViewport';
import { EmptyState } from '../../components/ui/States';
import { Button } from '../../components/ui/Button';
import { LinkButton, LoadingCards, PageStack, QueryError } from '../../components/features/common/Page';
import { RecommendationCard } from '../../components/features/recommendation/RecommendationCard';
import {
  EMPTY_FILTERS,
  RecommendationFilters,
  toApiFilter,
  type FilterOptions,
  type FilterValues,
} from '../../components/features/recommendation/RecommendationFilters';
import '../../components/features/recommendation/recommendation.css';
import './picks.css';

const KEYS = Object.keys(EMPTY_FILTERS) as (keyof FilterValues)[];

/** Filters live in the URL, so a filtered inbox can be bookmarked and Back works. */
function useFilterParams(): [FilterValues, (v: FilterValues) => void] {
  const [params, setParams] = useSearchParams();
  const value = useMemo(() => {
    const v = { ...EMPTY_FILTERS };
    for (const k of KEYS) {
      const p = params.get(k);
      if (p !== null) v[k] = p;
    }
    return v;
  }, [params]);
  const set = (next: FilterValues) => {
    const p = new URLSearchParams();
    for (const k of KEYS) if (next[k] !== EMPTY_FILTERS[k]) p.set(k, next[k]);
    setParams(p, { replace: true });
  };
  return [value, set];
}

function uniqueSorted(list: string[]): string[] {
  return Array.from(new Set(list.filter(Boolean))).sort((a, b) => a.localeCompare(b));
}

export default function PicksPage() {
  const viewport = useViewport();
  const [filters, setFilters] = useFilterParams();
  const apiFilter = toApiFilter(filters);
  const list = useRecommendations(apiFilter);
  // Unfiltered list, only to fill the filter menus with what exists.
  const all = useRecommendations();

  const options: FilterOptions = useMemo(() => {
    const src = all.data ?? list.data ?? [];
    return {
      competitions: uniqueSorted(src.map((r) => r.fixture.competition)),
      bookmakers: uniqueSorted(src.map((r) => r.quote.bookmaker)),
      strategies: uniqueSorted(src.flatMap((r) => r.strategies.map((s) => s.key))),
    };
  }, [all.data, list.data]);

  const filtered = Object.keys(apiFilter).some((k) => k !== 'status') || filters.status !== EMPTY_FILTERS.status;
  const recs = list.data ?? [];
  const waiting = recs.filter((r) => r.status === 'AWAITING_USER').length;

  let summary: string;
  if (list.isPending) summary = 'Loading your picks...';
  else if (list.isError) summary = 'Your picks could not be loaded.';
  else if (filters.status === 'AWAITING_USER') {
    summary =
      waiting === 0
        ? 'Nothing is waiting for you right now.'
        : `${waiting} ${waiting === 1 ? 'pick is' : 'picks are'} waiting for you. For each one, say Accept bet or Don't bet.`;
  } else summary = `${recs.length} ${recs.length === 1 ? 'pick' : 'picks'} match your filters.`;

  return (
    <PageStack className="picks-page">
      <div className="picks-head">
        <div className="picks-head__text">
          <p className="picks-head__summary" aria-live="polite">
            {summary}
          </p>
          <p className="picks-head__hint">
            The AI only suggests. Nothing is ever placed until you press Accept bet and confirm.
          </p>
        </div>
        <RecommendationFilters
          value={filters}
          onChange={setFilters}
          options={options}
          phone={viewport === 'phone'}
          resultCount={list.data?.length}
        />
      </div>

      {list.isPending ? (
        <LoadingCards count={2} height="12rem" label="Loading picks" />
      ) : list.isError ? (
        <QueryError error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} title="Your picks didn't load" />
      ) : recs.length === 0 ? (
        filtered ? (
          <EmptyState
            icon={<SlidersHorizontal />}
            title="No picks match these filters"
            description="Try fewer filters, or show all picks."
            action={
              <Button variant="secondary" onClick={() => setFilters(EMPTY_FILTERS)}>
                Clear filters
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={<Inbox />}
            title="No picks waiting right now"
            description="When the AI finds a bet that looks like good value, it shows up here. Picks usually appear about 1 hour before kick-off, when the lineups come out."
            action={
              <LinkButton to="/live" variant="secondary">
                See the matches we watch
              </LinkButton>
            }
          />
        )
      ) : (
        <>
        <h2 className="visually-hidden">Your picks</h2>
        <ul className="picks-list" aria-label="Picks">
          {recs.map((r) => (
            <li key={r.id}>
              <RecommendationCard rec={r} />
            </li>
          ))}
        </ul>
        </>
      )}
    </PageStack>
  );
}
