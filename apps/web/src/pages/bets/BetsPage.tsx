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

type TabKey = 'accepted' | 'waiting' | 'problems' | 'open' | 'settled';

const TAB_STATES: Record<TabKey, BetIntentState[]> = {
  accepted: ['BOOKMAKER_ACCEPTED', 'SETTLED', 'VOIDED'],
  waiting: ['CREATED', 'AWAITING_USER', 'ACCEPTED_BY_USER', 'REVALIDATING', 'SUBMISSION_PENDING'],
  problems: ['BOOKMAKER_REJECTED', 'FAILED', 'SUBMISSION_UNKNOWN'],
  open: ['BOOKMAKER_ACCEPTED'],
  settled: ['SETTLED', 'VOIDED'],
};

const TAB_LABEL: Record<TabKey, string> = {
  accepted: 'Accepted',
  waiting: 'Waiting',
  problems: 'Problems',
  open: 'Open',
  settled: 'Settled',
};

const TAB_EMPTY: Record<TabKey, { title: string; text: string }> = {
  accepted: { title: 'No accepted bets yet', text: 'Bets show up here once they are placed. Accept a pick to place your first one.' },
  waiting: { title: 'Nothing is waiting', text: 'Bets that are being checked or sent show up here for a few seconds.' },
  problems: {
    title: 'No problems',
    text: 'Bets that were refused, stopped, or where we are not sure yet if they went through would show up here.',
  },
  open: { title: 'No open bets', text: 'Placed bets wait here until the match is over.' },
  settled: { title: 'No finished bets yet', text: 'When a match is over, its bets move here with the result.' },
};

const TAB_KEYS = Object.keys(TAB_STATES) as TabKey[];

function sortNewest(a: BetView, b: BetView) {
  return b.updatedAtUtc.localeCompare(a.updatedAtUtc);
}

export default function BetsPage() {
  const viewport = useViewport();
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab') as TabKey | null;
  const tab: TabKey = tabParam && TAB_KEYS.includes(tabParam) ? tabParam : 'accepted';
  const mode: ExecutionMode = params.get('mode') === 'LIVE' ? 'LIVE' : 'PAPER';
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
  const inMode = all.filter((b) => b.mode === mode).sort(sortNewest);

  const setParam = (key: string, value: string, fallback: string) => {
    const next = new URLSearchParams(params);
    if (value === fallback) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };

  const renderList = (key: TabKey) => {
    const list = inMode.filter((b) => TAB_STATES[key].includes(b.state));
    if (list.length === 0) {
      if (mode === 'LIVE') {
        return (
          <EmptyState
            icon={<Zap />}
            title="No real-money bets"
            description="Real-money betting is locked for now. Every bet you make is a paper bet (practice, no real money)."
          />
        );
      }
      return (
        <EmptyState
          icon={<Inbox />}
          title={TAB_EMPTY[key].title}
          description={TAB_EMPTY[key].text}
          action={
            key === 'accepted' ? (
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
      <SegmentedControl<ExecutionMode>
        label="Which bets"
        hideLabel
        value={mode}
        onChange={(v) => setParam('mode', v, 'PAPER')}
        options={[
          // No counts until the bets are loaded: "(0)" on an error screen would be a lie.
          { value: 'PAPER', label: bets.data ? `Paper bets (${paperCount})` : 'Paper bets', icon: <FlaskConical /> },
          { value: 'LIVE', label: bets.data ? `Real money (${liveCount})` : 'Real money', icon: <Zap /> },
        ]}
      />
      <p className="bets-intro plate-band">
        {mode === 'PAPER'
          ? 'Paper bets are practice. They are tracked like real bets, but no real money moves.'
          : 'Real-money bets use money in your bookmaker account. This is kept apart from paper bets.'}
      </p>
      <StaleNotice queries={[bets]} />
      {bets.isPending ? (
        <LoadingCards count={3} height="4rem" label="Loading your bets" />
      ) : bets.data === undefined ? (
        <QueryError error={bets.error} onRetry={() => void bets.refetch()} retrying={bets.isFetching} title="Your bets didn't load" />
      ) : (
        <Tabs<TabKey>
          label="Bet groups"
          value={tab}
          onChange={(v) => setParam('tab', v, 'accepted')}
          items={TAB_KEYS.map((k) => ({
            value: k,
            label: TAB_LABEL[k],
            count: inMode.filter((b) => TAB_STATES[k].includes(b.state)).length,
            content: renderList(k),
          }))}
        />
      )}
    </PageStack>
  );
}
