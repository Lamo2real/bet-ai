import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FlaskConical, Inbox, Zap } from 'lucide-react';
import type { BetIntentState, BetView, ExecutionMode, Recommendation } from '../../api/types';
import { useBets, useRecommendations } from '../../api/hooks';
import { useViewport } from '../../app/useViewport';
import { SegmentedControl } from '../../components/ui/Inputs';
import { Tabs } from '../../components/ui/Navigation';
import { EmptyState } from '../../components/ui/States';
import { LinkButton, LoadingCards, PageStack, QueryError } from '../../components/features/common/Page';
import { StaleNotice } from '../../components/features/common/QueryState';
import { BetCards, BetsTable } from '../../components/features/bets/BetsView';

type TabKey = 'all' | 'open' | 'problems' | 'finished';

/** The groups split the bets with no overlap: every bet is in All and in exactly one other tab. */
const TAB_STATES: Record<Exclude<TabKey, 'all'>, readonly BetIntentState[]> = {
  open: ['CREATED', 'AWAITING_USER', 'ACCEPTED_BY_USER', 'REVALIDATING', 'SUBMISSION_PENDING', 'BOOKMAKER_ACCEPTED'],
  problems: ['BOOKMAKER_REJECTED', 'FAILED', 'SUBMISSION_UNKNOWN'],
  finished: ['SETTLED', 'VOIDED'],
};

const TAB_LABEL: Record<TabKey, string> = {
  all: 'All',
  open: 'Open',
  problems: 'Needs attention',
  finished: 'Finished',
};

const TAB_EMPTY: Record<TabKey, { title: string; text: string }> = {
  all: { title: 'No bets yet', text: 'Accept a pick to place your first one.' },
  open: { title: 'No open bets', text: 'Placed bets wait here until the match is over.' },
  problems: { title: 'Nothing needs attention', text: 'Refused bets, and bets we are not sure went through, show here.' },
  finished: { title: 'No finished bets yet', text: 'When a match is over, its bets move here with the result.' },
};

const TAB_KEYS: TabKey[] = ['all', 'open', 'problems', 'finished'];

/** Older links (the accept sheet, saved bookmarks) used these names. */
const OLD_TAB: Record<string, TabKey> = { accepted: 'all', waiting: 'open', settled: 'finished' };

function readTab(raw: string | null): TabKey {
  if (!raw) return 'all';
  if ((TAB_KEYS as string[]).includes(raw)) return raw as TabKey;
  return OLD_TAB[raw] ?? 'all';
}

function inTab(key: TabKey, bet: BetView): boolean {
  return key === 'all' || TAB_STATES[key].includes(bet.state);
}

function sortNewest(a: BetView, b: BetView) {
  return b.updatedAtUtc.localeCompare(a.updatedAtUtc);
}

export default function BetsPage() {
  const viewport = useViewport();
  const [params, setParams] = useSearchParams();
  const tab = readTab(params.get('tab'));
  const bets = useBets();
  const recsQuery = useRecommendations();

  const recs = useMemo(() => {
    const m = new Map<string, Recommendation>();
    for (const r of recsQuery.data ?? []) m.set(r.id, r);
    return m;
  }, [recsQuery.data]);

  const all = bets.data ?? [];
  const paperCount = all.filter((b) => b.mode === 'PAPER').length;
  const liveCount = all.length - paperCount;
  // The paper or real money switch only shows once both kinds exist. With one kind, that kind is
  // shown (real money is locked today, so in practice every bet is a paper bet).
  const showModes = paperCount > 0 && liveCount > 0;
  const mode: ExecutionMode = showModes
    ? params.get('mode') === 'LIVE'
      ? 'LIVE'
      : 'PAPER'
    : liveCount > 0 && paperCount === 0
      ? 'LIVE'
      : 'PAPER';
  const inMode = all.filter((b) => b.mode === mode).sort(sortNewest);

  const setParam = (key: string, value: string, fallback: string) => {
    const next = new URLSearchParams(params);
    if (value === fallback) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };

  const renderList = (key: TabKey) => {
    const list = inMode.filter((b) => inTab(key, b));
    if (list.length === 0) {
      return (
        <EmptyState
          icon={<Inbox />}
          title={TAB_EMPTY[key].title}
          description={TAB_EMPTY[key].text}
          action={
            key === 'all' ? (
              <LinkButton to="/picks" variant="secondary">
                Review picks
              </LinkButton>
            ) : undefined
          }
        />
      );
    }
    // Phones and tablets get stacked rows: from 768 to 1179 px the table would clip its columns.
    return viewport !== 'desktop' ? <BetCards bets={list} recs={recs} /> : <BetsTable bets={list} recs={recs} />;
  };

  return (
    <PageStack>
      {showModes ? (
        <SegmentedControl<ExecutionMode>
          label="Which bets"
          hideLabel
          value={mode}
          onChange={(v) => setParam('mode', v, 'PAPER')}
          options={[
            { value: 'PAPER', label: `Paper bets (${paperCount})`, icon: <FlaskConical /> },
            { value: 'LIVE', label: `Real money (${liveCount})`, icon: <Zap /> },
          ]}
        />
      ) : null}
      <StaleNotice queries={[bets]} />
      {bets.isPending ? (
        <LoadingCards count={3} height="4rem" label="Loading your bets" />
      ) : bets.data === undefined ? (
        <QueryError error={bets.error} onRetry={() => void bets.refetch()} retrying={bets.isFetching} title="Your bets didn't load" />
      ) : (
        <Tabs<TabKey>
          label="Bet groups"
          value={tab}
          onChange={(v) => setParam('tab', v, 'all')}
          items={TAB_KEYS.map((k) => ({ key: k, count: inMode.filter((b) => inTab(k, b)).length }))
            // An empty group is a tab to nowhere: only All and the open tab show at zero.
            .filter(({ key, count }) => count > 0 || key === 'all' || key === tab)
            .map(({ key, count }) => ({ value: key, label: TAB_LABEL[key], count, content: renderList(key) }))}
        />
      )}
    </PageStack>
  );
}
