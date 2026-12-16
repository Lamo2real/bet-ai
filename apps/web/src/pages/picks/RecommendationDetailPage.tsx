import { useParams } from 'react-router-dom';
import { ArrowLeft, Bot, SearchX } from 'lucide-react';
import { useBets, useRecommendation } from '../../api/hooks';
import { ApiClientError } from '../../api/client';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { EmptyState } from '../../components/ui/States';
import { LinkButton, LoadingCards, PageStack, QueryError, Section } from '../../components/features/common/Page';
import { StaleNotice } from '../../components/features/common/QueryState';
import { useNow, useTimeZone } from '../../components/features/common/hooks';
import { RecommendationCard } from '../../components/features/recommendation/RecommendationCard';
import { AiAnalystPanel } from '../../components/features/ai/AiAnalystPanel';
import { formatClock } from '../../components/features/recommendation/recFormat';
import { BetHistory, BetStateChip } from '../../components/features/bets/BetsView';
import { ModeChip } from '../../components/features/common/ModeChips';
import { formatMoney, formatOdds, timeAgo } from '../../lib/format';
import './picks.css';

interface Moment {
  key: string;
  title: string;
  at: string;
}

export default function RecommendationDetailPage() {
  const { id } = useParams();
  const rec = useRecommendation(id);
  const bets = useBets();
  const now = useNow();
  const timeZone = useTimeZone();

  const back = (
    <LinkButton to="/picks" variant="ghost" icon={<ArrowLeft aria-hidden="true" />} className="detail-back">
      Back to picks
    </LinkButton>
  );

  if (rec.isPending) {
    return (
      <PageStack className="detail-page">
        {back}
        <LoadingCards count={1} height="20rem" label="Loading this pick" />
      </PageStack>
    );
  }

  if (rec.data === undefined) {
    const notFound = rec.error instanceof ApiClientError && rec.error.status === 404;
    return (
      <PageStack className="detail-page">
        {back}
        {notFound ? (
          <EmptyState
            icon={<SearchX />}
            title="We couldn't find this pick"
            description="It may have been removed, or the link is wrong. Your picks are all on the Picks page."
          />
        ) : (
          <QueryError error={rec.error} onRetry={() => void rec.refetch()} retrying={rec.isFetching} title="This pick didn't load" />
        )}
      </PageStack>
    );
  }

  const r = rec.data;
  const related = (bets.data ?? []).filter((b) => b.recommendationId === r.id);

  const moments: Moment[] = [
    { key: 'created', title: 'The AI made this pick', at: r.createdAtUtc },
    ...(r.freshness.lineupAtUtc ? [{ key: 'lineup', title: 'Lineup info last updated', at: r.freshness.lineupAtUtc }] : []),
    ...(r.freshness.statsAtUtc ? [{ key: 'stats', title: 'Player stats last updated', at: r.freshness.statsAtUtc }] : []),
    { key: 'odds', title: 'Odds last checked', at: r.freshness.oddsCheckedAtUtc },
    { key: 'expires', title: 'Pick expires', at: r.expiresAtUtc },
    { key: 'kickoff', title: 'Kick-off', at: r.fixture.kickoffUtc },
  ].sort((a, b) => a.at.localeCompare(b.at));

  return (
    <PageStack className="detail-page">
      <div className="detail-top">
        {back}
        <a
          href="#ai-analyst"
          className="btn btn--ghost btn--sm detail-ai-jump"
          onClick={(e) => {
            const target = document.getElementById('ai-analyst');
            if (!target) return;
            e.preventDefault();
            const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
            target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
            // Move keyboard and screen reader focus to the section heading too.
            const heading = document.getElementById('ai-analyst-title');
            heading?.setAttribute('tabindex', '-1');
            heading?.focus({ preventScroll: true });
          }}
        >
          <span className="btn__icon">
            <Bot aria-hidden="true" />
          </span>
          <span className="btn__label">Ask the AI about this pick</span>
        </a>
      </div>
      <StaleNotice queries={[rec, bets]} />
      <RecommendationCard rec={r} expanded />

      <AiAnalystPanel recId={r.id} />

      <Section title="History" description="Everything that happened with this pick, oldest first. Times are in your time zone.">
        <LiquidGlass variant="card" className="f-panel">
          <ol className="timeline">
            {moments.map((m) => {
              const past = new Date(m.at).getTime() <= now.getTime();
              return (
                <li key={m.key} className={['timeline__item', past ? 'is-done' : 'is-future'].join(' ')}>
                  <span className="timeline__dot" aria-hidden="true" />
                  <div>
                    <p className="timeline__title">
                      {m.title}
                      {past ? '' : ' (still to come)'}
                    </p>
                    <p className="timeline__sub">
                      {formatClock(m.at, timeZone)} ({timeAgo(m.at, now)})
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        </LiquidGlass>
      </Section>

      <Section
        title="Bets from this pick"
        description="If you accepted this pick, the bet and every step it went through are shown here."
      >
        {bets.isPending ? (
          <LoadingCards count={1} height="4rem" label="Loading bets for this pick" />
        ) : bets.data === undefined ? (
          <QueryError error={bets.error} onRetry={() => void bets.refetch()} retrying={bets.isFetching} title="Bets didn't load" />
        ) : related.length === 0 ? (
          <p className="muted">No bet was made from this pick.</p>
        ) : (
          related.map((b) => (
            <LiquidGlass key={b.id} variant="card" className="f-panel detail-history">
              <div className="f-chips">
                <BetStateChip state={b.state} size="md" />
                <ModeChip mode={b.mode} />
              </div>
              <p>
                {formatMoney(b.stake)} at odds {formatOdds(b.acceptedOdds ?? b.requestedOdds)} with {b.bookmaker}
                {b.platformReference ? `. Reference ${b.platformReference}` : ''}.
              </p>
              <BetHistory bet={b} />
            </LiquidGlass>
          ))
        )}
      </Section>
    </PageStack>
  );
}
