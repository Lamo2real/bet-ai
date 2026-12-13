import { Link } from 'react-router-dom';
import { ArrowRight, Database, FlaskConical, Inbox, OctagonX } from 'lucide-react';
import type { Overview, Recommendation } from '../../api/types';
import Decimal from 'decimal.js';
import { useOverview, useRecommendations } from '../../api/hooks';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { InfoTip } from '../../components/ui/InfoTip';
import { StatTile } from '../../components/ui/StatTile';
import { StatusChip } from '../../components/ui/StatusChip';
import { Skeleton } from '../../components/ui/Skeleton';
import { LinkButton, MoreLink, Notice, PageStack, QueryError, Section } from '../../components/features/common/Page';
import { RecordChips } from '../../components/features/common/ModeChips';
import { ResponsibleGamblingNote } from '../../components/features/common/ResponsibleGamblingNote';
import { useNow, useTimeZone } from '../../components/features/common/hooks';
import { FEED_STATUS_INFO, settingForBlockCode } from '../../components/features/common/labels';
import { formatKickoff, formatMoney, formatOdds, formatPercent, formatRelative, timeAgo } from '../../lib/format';
import { overviewRoiText } from '../../lib/performance';
import './overview.css';

function greeting(now: Date, timeZone: string): string {
  let hour = now.getHours();
  try {
    hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now));
  } catch {
    /* keep local hour */
  }
  if (hour < 5) return 'Good night';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function isZero(amount: string): boolean {
  try {
    return new Decimal(amount).isZero();
  } catch {
    return false;
  }
}

/** "You have 3 picks waiting. Nothing is at risk right now." */
export function summarySentence(o: Overview): string {
  const n = o.awaitingRecommendations;
  const picks = n === 0 ? 'No picks are waiting for you.' : `You have ${n} ${n === 1 ? 'pick' : 'picks'} waiting.`;
  const paper = o.mode === 'PAPER' ? 'practice money' : 'money';
  const risk =
    o.openBets === 0 || isZero(o.openExposure.amount)
      ? 'Nothing is at risk right now.'
      : `${formatMoney(o.openExposure)} of ${paper} is in ${o.openBets} open ${o.openBets === 1 ? 'bet' : 'bets'}.`;
  return `${picks} ${risk}`;
}

function profitTone(amount: string): 'positive' | 'negative' | 'neutral' {
  try {
    const d = new Decimal(amount);
    if (d.greaterThan(0)) return 'positive';
    if (d.lessThan(0)) return 'negative';
  } catch {
    /* fall through */
  }
  return 'neutral';
}

function RecentPick({ rec }: { rec: Recommendation }) {
  const now = useNow();
  const timeZone = useTimeZone();
  const kickoff = formatKickoff(rec.fixture.kickoffUtc, timeZone, now);
  return (
    <li>
      <Link to={`/picks/${encodeURIComponent(rec.id)}`} className="ov-pick">
        <span className="ov-pick__main">
          <span className="ov-pick__title">
            {rec.player.name}: {rec.market.label}
          </span>
          <span className="ov-pick__sub">
            {rec.fixture.homeTeam} vs {rec.fixture.awayTeam} · {kickoff.absolute}
          </span>
          <span className="ov-pick__sub">Expires {formatRelative(rec.expiresAtUtc, now)}</span>
        </span>
        <span className="ov-pick__end">
          <span className="ov-pick__odds tabular">{formatOdds(rec.quote.odds)}</span>
          <span className="ov-pick__conf">Confidence {rec.confidence}/100</span>
        </span>
        <ArrowRight className="ov-pick__arrow" aria-hidden="true" />
      </Link>
    </li>
  );
}

export default function OverviewPage() {
  const overview = useOverview();
  const recent = useRecommendations({ status: 'AWAITING_USER' });
  const now = useNow();
  const timeZone = useTimeZone();
  const o = overview.data;
  const roiText = o ? overviewRoiText(o.settledBets, o.roi, (r) => formatPercent(r, { signed: true })) : undefined;
  const stopLink = settingForBlockCode('GLOBAL_STOP');

  return (
    <PageStack className="ov-page">
      <div className="ov-hello">
        <p className="ov-hello__greeting">{greeting(now, timeZone)}.</p>
        {overview.isPending ? (
          <Skeleton width="min(28rem, 90%)" height="1.6rem" label="Loading your summary" />
        ) : o ? (
          <p className="ov-hello__summary" aria-live="polite">
            {summarySentence(o)}
          </p>
        ) : null}
        <LinkButton to="/picks" variant="secondary" size="lg" icon={<Inbox aria-hidden="true" />} className="ov-hello__cta">
          Review picks{o && o.awaitingRecommendations > 0 ? ` (${o.awaitingRecommendations})` : ''}
        </LinkButton>
      </div>

      {overview.isError ? (
        <QueryError
          error={overview.error}
          onRetry={() => void overview.refetch()}
          retrying={overview.isFetching}
          title="Your overview didn't load"
        />
      ) : null}

      {o ? (
        <div className="ov-notices">
          {o.globalStop ? (
            <Notice
              tone="danger"
              icon={<OctagonX />}
              title="Stop betting is on"
              action={
                stopLink ? (
                  <LinkButton to={stopLink.to} variant="secondary" size="sm">
                    Open setting
                  </LinkButton>
                ) : undefined
              }
            >
              No bet can be placed until you turn it off. Picks still arrive so you can read them.
            </Notice>
          ) : null}
          {o.mode === 'PAPER' ? (
            <Notice icon={<FlaskConical />} title="You are in paper mode">
              Every bet is practice. No real money is used.
            </Notice>
          ) : null}
          {o.dataSource === 'DEMO' ? (
            <Notice tone="warning" icon={<Database />} title="This is demo data">
              Clubs, players, bookmakers and prices are made up so you can try the app. They are not real.
            </Notice>
          ) : null}
        </div>
      ) : null}

      {!overview.isError ? (
        <section aria-label="Your money" className="f-grid f-grid--tiles">
          <StatTile
            loading={overview.isPending}
            label={o?.mode === 'PAPER' ? 'Practice money' : 'Money to bet with'}
            extra={<InfoTip title="Bankroll">The total money set aside for betting{o?.mode === 'PAPER' ? '. In paper mode it is pretend money.' : '.'}</InfoTip>}
            value={o ? formatMoney(o.bankroll) : ''}
            hint={o?.mode === 'PAPER' ? 'Pretend money, for practice' : undefined}
          />
          <StatTile
            loading={overview.isPending}
            label="Money in open bets"
            extra={<InfoTip term="exposure" />}
            value={o ? formatMoney(o.openExposure) : ''}
            hint={o ? `${o.openBets} ${o.openBets === 1 ? 'bet' : 'bets'} not finished yet` : undefined}
          />
          <StatTile
            loading={overview.isPending}
            label="Profit or loss"
            extra={<InfoTip title="Profit or loss">Money won minus money lost, on finished bets only. Skipped picks are never counted.</InfoTip>}
            value={o ? formatMoney(o.profitLoss, { signed: true }) : ''}
            status={
              o ? (
                <StatusChip
                  tone={profitTone(o.profitLoss.amount)}
                  label={profitTone(o.profitLoss.amount) === 'positive' ? 'Up' : profitTone(o.profitLoss.amount) === 'negative' ? 'Down' : 'Even'}
                  size="sm"
                />
              ) : undefined
            }
            hint={o ? `From ${o.settledBets} finished ${o.settledBets === 1 ? 'bet' : 'bets'}` : undefined}
          />
          <StatTile
            loading={overview.isPending}
            label="Return on money bet (ROI)"
            extra={
              <InfoTip title="ROI" align="end">
                Profit divided by the total stake of finished bets. +5% means you won 5 for every 100 you bet. With only a few bets this
                jumps around a lot.
              </InfoTip>
            }
            value={roiText?.early ? <span className="stat-tile__early">{roiText.value}</span> : (roiText?.value ?? '')}
            hint={roiText?.hint}
          />
        </section>
      ) : null}

      <div className="ov-columns">
        <Section title="Picks waiting for you" action={<MoreLink to="/picks">All picks</MoreLink>}>
          <LiquidGlass variant="card" className="f-panel">
            {recent.isPending ? (
              <div className="ov-skel">
                <Skeleton height="3.5rem" label="Loading picks" />
                <Skeleton height="3.5rem" />
                <Skeleton height="3.5rem" />
              </div>
            ) : recent.isError ? (
              <QueryError error={recent.error} onRetry={() => void recent.refetch()} retrying={recent.isFetching} title="Picks didn't load" />
            ) : (recent.data ?? []).length === 0 ? (
              <p className="muted">No picks are waiting. New ones usually appear about 1 hour before kick-off, when lineups come out.</p>
            ) : (
              <>
                <ul className="ov-picks">
                  {(recent.data ?? []).slice(0, 3).map((r) => (
                    <RecentPick key={r.id} rec={r} />
                  ))}
                </ul>
                {o ? <RecordChips mode={o.mode} dataSource={o.dataSource} /> : null}
              </>
            )}
          </LiquidGlass>
        </Section>

        <Section title="Data feeds" description="Where the app gets lineups and prices." action={<MoreLink to="/health">System health</MoreLink>}>
          <LiquidGlass variant="card" className="f-panel">
            {overview.isPending ? (
              <div className="ov-skel">
                <Skeleton height="2.5rem" label="Loading data feeds" />
                <Skeleton height="2.5rem" />
              </div>
            ) : o && o.feeds.length > 0 ? (
              <ul className="f-rows">
                {o.feeds.map((f) => {
                  const info = FEED_STATUS_INFO[f.status] ?? FEED_STATUS_INFO.NOT_CONFIGURED!;
                  return (
                    <li key={f.name} className="f-row">
                      <div className="f-row__main">
                        <span className="f-row__title">{f.name}</span>
                        <span className="f-row__sub">Last update: {timeAgo(f.lastUpdateUtc, now)}</span>
                      </div>
                      <div className="f-row__end">
                        <StatusChip tone={info.tone} label={info.label} size="sm" title={info.explain} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="muted">No data feeds are set up yet.</p>
            )}
          </LiquidGlass>
        </Section>
      </div>

      <ResponsibleGamblingNote variant="footer" />
    </PageStack>
  );
}
