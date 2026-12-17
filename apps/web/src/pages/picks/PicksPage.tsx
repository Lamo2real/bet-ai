import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { ArrowUp, Inbox, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { useRecommendations } from '../../api/hooks';
import { useViewport } from '../../app/useViewport';
import { EmptyState } from '../../components/ui/States';
import { Button } from '../../components/ui/Button';
import { LinkButton, LoadingCards, PageStack, QueryError } from '../../components/features/common/Page';
import { useNowEvery, useTimeZone } from '../../components/features/common/hooks';
import { PICKS_TIMING } from '../../components/features/common/labels';
import { SLOW_TEXT, StaleNotice, useSlow } from '../../components/features/common/QueryState';
import { MatchHeader } from '../../components/features/recommendation/cardParts';
import { useOpenSheets } from '../../components/features/recommendation/openSheets';
import { RecommendationCard } from '../../components/features/recommendation/RecommendationCard';
import {
  EMPTY_FILTERS,
  RecommendationFilters,
  toApiFilter,
  type FilterOptions,
  type FilterValues,
} from '../../components/features/recommendation/RecommendationFilters';
import { morphPicks } from '../../components/features/recommendation/listMorph';
import { useProgressiveCount } from './progressive';
import { arrivalIndex, commitHeld, groupByMatch, hasRunOut, heldPillLabel, reconcileHeld, type HeldList } from './heldList';
import '../../components/features/recommendation/recommendation.css';
import './picks.css';

const KEYS = Object.keys(EMPTY_FILTERS) as (keyof FilterValues)[];

/** Filters live in the URL, so a filtered list can be bookmarked and Back works. */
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
  const timeZone = useTimeZone();
  const now = useNowEvery(15_000);
  const [filters, setFilters] = useFilterParams();
  const apiFilter = toApiFilter(filters);
  const filterKey = JSON.stringify(apiFilter);
  const list = useRecommendations(apiFilter);
  // Unfiltered list, only to fill the filter menus with what exists.
  const all = useRecommendations();
  const slow = useSlow(list.isPending);
  // Cards whose ACCEPT BET sheet is open never leave the list under it (heldList.ts).
  const openSheets = useOpenSheets();

  // What is on screen. Background refetches never insert above the card in view (heldList.ts).
  const [held, setHeld] = useState<HeldList | null>(null);
  const [arrived, setArrived] = useState<string[]>([]);
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!list.data) return;
    setHeld((prev) => reconcileHeld(prev, filterKey, list.data, Date.now(), openSheets));
  }, [list.data, filterKey, openSheets]);

  const options: FilterOptions = useMemo(() => {
    const src = all.data ?? list.data ?? [];
    return {
      competitions: uniqueSorted(src.map((r) => r.fixture.competition)),
      bookmakers: uniqueSorted(src.map((r) => r.quote.bookmaker)),
      strategies: uniqueSorted(src.flatMap((r) => r.strategies.map((s) => s.key))),
    };
  }, [all.data, list.data]);

  const filtered = Object.keys(apiFilter).some((k) => k !== 'status') || filters.status !== EMPTY_FILTERS.status;
  const current = held && held.key === filterKey ? held : null;
  const recs = current?.shown ?? list.data ?? [];
  const nowMs = now.getTime();
  const ranOut = recs.filter((r) => r.status === 'AWAITING_USER' && hasRunOut(r, nowMs)).length;
  const waiting = recs.filter((r) => r.status === 'AWAITING_USER' && !hasRunOut(r, nowMs)).length;
  const pill = heldPillLabel(current?.held.length ?? 0, ranOut);
  const items = groupByMatch(recs);
  const drawn = useProgressiveCount(items.length);

  const refreshList = () => {
    const data = list.data;
    if (!current || !data) return;
    const { next, arrived: came } = commitHeld(current, data, Date.now());
    void morphPicks(listRef.current, () =>
      flushSync(() => {
        setHeld(next);
        setArrived(came);
      }),
    );
  };

  let summary: string;
  if (list.isPending) summary = slow ? SLOW_TEXT : 'Loading your picks...';
  else if (list.data === undefined) summary = 'Your picks could not be loaded.';
  else if (filters.status === 'AWAITING_USER') {
    summary = waiting === 0 ? 'Nothing is waiting for you right now.' : `${waiting} ${waiting === 1 ? 'pick' : 'picks'} waiting.`;
  } else summary = `${recs.length} ${recs.length === 1 ? 'pick' : 'picks'} match your filters.`;

  return (
    <PageStack className="picks-page">
      <div className="picks-head">
        <div className="picks-head__text plate-band">
          <p className="picks-head__summary" role="status">
            {summary}
          </p>
          <p className="picks-head__hint">
            The AI only suggests. Nothing is ever placed until you press Accept bet and confirm.
          </p>
          <p className="picks-head__hint">{PICKS_TIMING}</p>
        </div>
        <RecommendationFilters
          value={filters}
          onChange={setFilters}
          options={options}
          phone={viewport === 'phone'}
          resultCount={list.data?.length}
        />
      </div>

      <StaleNotice queries={[list]} />

      {list.isPending ? (
        <LoadingCards count={2} height="12rem" label="Loading picks" slowNote={false} />
      ) : list.data === undefined ? (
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
            description="When the AI finds a bet that looks like good value, it shows up here."
            action={
              <LinkButton to="/live" variant="secondary">
                See the matches we watch
              </LinkButton>
            }
          />
        )
      ) : (
        <section className="picks-feed" aria-labelledby="picks-list-title">
          <h2 id="picks-list-title" className="visually-hidden">
            Your picks
          </h2>
          {/* A zero-height sticky slot: the pill floats over the list and never pushes a card down. */}
          <div className="picks-held" data-open={pill ? '' : undefined}>
            {pill ? (
              <button type="button" className="picks-held__pill" onClick={refreshList}>
                {(current?.held.length ?? 0) > 0 ? <ArrowUp aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
                <span>{pill}</span>
              </button>
            ) : null}
          </div>
          <p className="visually-hidden" aria-live="polite">
            {(current?.held.length ?? 0) > 0 ? `${pill}.` : ''}
          </p>
          <ul className="picks-list" aria-label="Picks" ref={listRef}>
            {items.slice(0, drawn).map(({ rec: r, firstOfMatch }, i) => {
              const enter = arrivalIndex(arrived, r.id);
              // One item per pick (the held list, the morphs and the arrival stagger count picks); the match
              // line sits in the item of the match's first pick.
              return (
                <li
                  key={r.id}
                  className={['picks-list__item', firstOfMatch ? 'picks-list__item--match' : '', enter !== null ? 'picks-list__arrived' : '']
                    .filter(Boolean)
                    .join(' ')}
                  style={enter !== null ? ({ '--i': enter } as CSSProperties) : undefined}
                >
                  {firstOfMatch ? <MatchHeader fixture={r.fixture} timeZone={timeZone} className="picks-match plate-band" headingLevel={3} /> : null}
                  <RecommendationCard rec={r} listIndex={i} showMatch={false} />
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </PageStack>
  );
}
