import { useRef, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Clock, Database, FlaskConical, Inbox, MinusCircle, OctagonX, TrendingDown, TrendingUp } from 'lucide-react';
import type { Overview, Recommendation } from '../../api/types';

type Feed = Overview['feeds'][number];
import Decimal from 'decimal.js';
import { useOverview, useRecommendations } from '../../api/hooks';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { Disclosure } from '../../components/ui/Disclosure';
import { InfoTip } from '../../components/ui/InfoTip';
import { StatusChip } from '../../components/ui/StatusChip';
import { Skeleton } from '../../components/ui/Skeleton';
import { TickFigure } from '../../components/ui/TickFigure';
import { LinkButton, MoreLink, Notice, PageStack, QueryError, Section } from '../../components/features/common/Page';
import { SlowNote, StaleNotice } from '../../components/features/common/QueryState';
import { PriceScale } from '../../components/features/common/PriceScale';
import { ResponsibleGamblingNote } from '../../components/features/common/ResponsibleGamblingNote';
import { useNow, useTimeZone } from '../../components/features/common/hooks';
import { FEED_STATUS_INFO, settingForBlockCode } from '../../components/features/common/labels';
import { DEFAULT_TIME_ZONE, formatKickoff, formatMoney, formatOdds, formatPercent, formatTimeLeft, timeAgo } from '../../lib/format';
import { overviewRoiText } from '../../lib/performance';
import { useRouteTransition } from '../../app/useRouteTransition';
import { GetAppPrompt } from '../getapp/GetAppPrompt';
import './overview.css';

/** How many waiting picks the Home list shows (the rest are one click away). */
export const HOME_PICKS = 4;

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

/** "Monday 14 December" in the person's time zone (Europe/Stockholm by default). */
export function localDateText(now: Date, timeZone: string = DEFAULT_TIME_ZONE): string {
  const opts: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'long' };
  try {
    return new Intl.DateTimeFormat('en-GB', { ...opts, timeZone }).format(now);
  } catch {
    return new Intl.DateTimeFormat('en-GB', opts).format(now);
  }
}

/** When prices were last checked: the newest update of a price feed, else null (the clause is left out). */
export function pricesCheckedAt(feeds: readonly Feed[]): string | null {
  let newest: string | null = null;
  for (const f of feeds) {
    if (!f.lastUpdateUtc || !/odds|price/i.test(f.name)) continue;
    if (!newest || Date.parse(f.lastUpdateUtc) > Date.parse(newest)) newest = f.lastUpdateUtc;
  }
  return newest;
}

/** "Monday 14 December. Prices checked 2 min ago." The context line that replaces the greeting. */
export function contextLine(now: Date, timeZone: string, feeds: readonly Feed[] | undefined): string {
  const date = localDateText(now, timeZone);
  const checked = feeds ? pricesCheckedAt(feeds) : null;
  return checked ? `${date}. Prices checked ${timeAgo(checked, now)}.` : `${date}.`;
}

/** The one-line form of the paper and demo notes (phones). */
export function practiceLine(o: Pick<Overview, 'mode' | 'dataSource'>): string | null {
  const paper = o.mode === 'PAPER';
  const demo = o.dataSource === 'DEMO';
  if (paper && demo) return 'Practice mode with made-up data. No real money.';
  if (paper) return 'Practice mode. No real money.';
  if (demo) return 'Made-up data. Nothing here is real.';
  return null;
}

type Tone = 'positive' | 'negative' | 'neutral';

function profitTone(amount: string): Tone {
  try {
    const d = new Decimal(amount);
    if (d.greaterThan(0)) return 'positive';
    if (d.lessThan(0)) return 'negative';
  } catch {
    /* fall through */
  }
  return 'neutral';
}

const TONE_WORD: Record<Tone, string> = { positive: 'Up', negative: 'Down', neutral: 'Even' };
const TONE_ICON: Record<Tone, ReactNode> = {
  positive: <TrendingUp aria-hidden="true" />,
  negative: <TrendingDown aria-hidden="true" />,
  neutral: <MinusCircle aria-hidden="true" />,
};

function RecentPick({ rec, index, transition, enter }: { rec: Recommendation; index: number; transition: boolean; enter: boolean }) {
  const now = useNow();
  const timeZone = useTimeZone();
  const kickoff = formatKickoff(rec.fixture.kickoffUtc, timeZone, now);
  const left = formatTimeLeft(rec.expiresAtUtc, now);
  return (
    <li style={{ '--i': index } as CSSProperties} data-enter={enter ? undefined : 'none'}>
      <Link
        to={`/picks/${encodeURIComponent(rec.id)}`}
        className={['ov-pick', left.expired ? 'ov-pick--expired' : ''].join(' ')}
        viewTransition={transition}
      >
        <span className="ov-pick__main">
          <span className="ov-pick__title">
            {rec.player.name}: {rec.market.label}
          </span>
          <span className="ov-pick__sub">
            {rec.fixture.homeTeam} vs {rec.fixture.awayTeam}, {kickoff.absolute}
          </span>
          <span className="ov-pick__time">
            {left.expired ? <Clock aria-hidden="true" /> : null}
            {left.text}
          </span>
        </span>
        <span className="ov-pick__price">
          <span className="ov-pick__odds figure">
            <span className="visually-hidden">Odds </span>
            {formatOdds(rec.quote.odds)}
          </span>
          <PriceScale
            className="ov-pick__scale"
            ourChance={rec.estimatedProbability}
            impliedChance={rec.impliedProbability}
            drawId={`ov-${rec.id}`}
          />
        </span>
        <ArrowRight className="ov-pick__arrow" aria-hidden="true" />
      </Link>
    </li>
  );
}

/** A row of the money facts: label (with an optional explanation) and hint on the left, the figure on the right. */
function MoneyFact({
  label,
  extra,
  hint,
  loading,
  children,
}: {
  label: string;
  extra?: ReactNode;
  hint?: ReactNode;
  loading: boolean;
  children: ReactNode;
}) {
  return (
    <div className="ov-fact">
      <dt className="ov-fact__label">
        <span>{label}</span>
        {extra}
      </dt>
      <dd className="ov-fact__value">{loading ? <Skeleton width="7.5rem" height="1.75rem" radius="6px" /> : children}</dd>
      <dd className="ov-fact__hint">{loading ? <Skeleton width="9rem" height="0.875rem" radius="4px" /> : hint}</dd>
    </div>
  );
}

/** The money facts list (exported for tests). Figures change by rolling their characters, never by counting. */
export function MoneyFacts({ o, loading }: { o: Overview | undefined; loading: boolean }) {
  const roiText = o ? overviewRoiText(o.settledBets, o.roi, (r) => formatPercent(r, { signed: true })) : undefined;
  const tone = o ? profitTone(o.profitLoss.amount) : 'neutral';
  const paper = o?.mode !== 'LIVE';
  return (
    <LiquidGlass variant="card" className="f-panel ov-facts-panel">
      <dl className="ov-facts" aria-busy={loading || undefined}>
        <MoneyFact
          label={paper ? 'Practice money' : 'Money to bet with'}
          loading={loading}
          extra={<InfoTip title="Bankroll">The total money set aside for betting{paper ? '. In paper mode it is pretend money.' : '.'}</InfoTip>}
          hint={paper ? 'Pretend money, for practice' : undefined}
        >
          {o ? <TickFigure value={formatMoney(o.bankroll)} decimal={o.bankroll.amount} className="ov-fact__figure" /> : null}
        </MoneyFact>
        <MoneyFact
          label="In open bets"
          loading={loading}
          extra={<InfoTip term="exposure" />}
          hint={o ? `${o.openBets} ${o.openBets === 1 ? 'bet' : 'bets'} not finished yet` : undefined}
        >
          {o ? <TickFigure value={formatMoney(o.openExposure)} decimal={o.openExposure.amount} className="ov-fact__figure" /> : null}
        </MoneyFact>
        <MoneyFact
          label="Profit or loss"
          loading={loading}
          extra={<InfoTip title="Profit or loss">Money won minus money lost, on finished bets only. Skipped picks are never counted.</InfoTip>}
          hint={
            o ? (
              <span className="ov-fact__tone">
                <StatusChip tone={tone} label={TONE_WORD[tone]} icon={TONE_ICON[tone]} size="sm" />
                <span>
                  From {o.settledBets} finished {o.settledBets === 1 ? 'bet' : 'bets'}
                </span>
              </span>
            ) : undefined
          }
        >
          {o ? (
            <TickFigure value={formatMoney(o.profitLoss, { signed: true })} decimal={o.profitLoss.amount} className="ov-fact__figure" />
          ) : null}
        </MoneyFact>
        <MoneyFact
          label="Return on money bet (ROI)"
          loading={loading}
          extra={
            <InfoTip title="ROI" align="end">
              Profit divided by the total stake of finished bets. +5% means you won 5 for every 100 you bet. With only a few bets this jumps
              around a lot.
            </InfoTip>
          }
          hint={roiText?.hint}
        >
          {roiText ? (
            roiText.early ? (
              <span className="ov-fact__words">{roiText.value}</span>
            ) : (
              <TickFigure value={roiText.value} decimal={o?.roi ?? undefined} className="ov-fact__figure" />
            )
          ) : null}
        </MoneyFact>
      </dl>
    </LiquidGlass>
  );
}

function PicksList({ transition }: { transition: boolean }) {
  const recent = useRecommendations({ status: 'AWAITING_USER' });
  // The list staggers in on its first data arrival only, never on a refetch: the ids on screen when
  // the first data lands are remembered, and a pick that arrives later mounts without the rise.
  const sawPending = useRef(false);
  const firstIds = useRef<ReadonlySet<string> | null>(null);
  if (recent.isPending) sawPending.current = true;
  if (sawPending.current && firstIds.current === null && recent.data) {
    firstIds.current = new Set(recent.data.slice(0, HOME_PICKS).map((r) => r.id));
  }
  const stagger = firstIds.current !== null;
  if (recent.isPending) {
    return (
      <ul className="ov-picks" aria-busy="true" aria-label="Loading picks">
        {Array.from({ length: 3 }, (_, i) => (
          <li key={i} className="ov-pick ov-pick--skeleton" aria-hidden="true">
            <span className="ov-pick__main">
              <Skeleton width="60%" height="1.1rem" radius="4px" />
              <Skeleton width="85%" height="0.875rem" radius="4px" />
            </span>
            <span className="ov-pick__price">
              <Skeleton width="3rem" height="1.4rem" radius="4px" />
              <Skeleton width="100%" height="12px" radius="2px" />
            </span>
            <span className="ov-pick__arrow" />
          </li>
        ))}
      </ul>
    );
  }
  if (recent.data === undefined) {
    return <QueryError error={recent.error} onRetry={() => void recent.refetch()} retrying={recent.isFetching} title="Picks didn't load" />;
  }
  const items = (recent.data ?? []).slice(0, HOME_PICKS);
  if (items.length === 0) {
    return <p className="muted">No picks are waiting. New ones usually appear about 1 hour before kick-off, when lineups come out.</p>;
  }
  return (
    <ul className={['ov-picks', stagger ? 'enter-stagger' : ''].join(' ')}>
      {items.map((r, i) => (
        <RecentPick key={r.id} rec={r} index={i} transition={transition} enter={stagger && firstIds.current!.has(r.id)} />
      ))}
    </ul>
  );
}

export default function OverviewPage() {
  const overview = useOverview();
  const now = useNow();
  const timeZone = useTimeZone();
  const transition = useRouteTransition();
  const o = overview.data;
  // Same query as the picks list below (one request): only for the shared loading and refresh lines.
  const recent = useRecommendations({ status: 'AWAITING_USER' });
  // The full error only when there is nothing to show. A failed refresh keeps the last answer.
  const failed = overview.isError && o === undefined;
  const stopLink = settingForBlockCode('GLOBAL_STOP');
  const practice = o ? practiceLine(o) : null;

  return (
    <PageStack className="ov-page">
      <section className="ov-lead plate-band" aria-label="Today">
        <p className="ov-lead__context">{contextLine(now, timeZone, o?.feeds)}</p>
        {overview.isPending ? (
          <div className="ov-lead__headline-skeleton" role="status" aria-label="Loading your summary">
            <Skeleton width="min(26rem, 92%)" height="1.75rem" radius="6px" />
            <Skeleton width="min(20rem, 70%)" height="1.75rem" radius="6px" />
          </div>
        ) : o ? (
          <p className="ov-lead__headline" aria-live="polite">
            {summarySentence(o)}
          </p>
        ) : null}
        <div className="ov-lead__actions">
          <LinkButton to="/picks" variant="secondary" size="lg" icon={<Inbox aria-hidden="true" />} className="ov-lead__cta" viewTransition={transition}>
            Review picks{o && o.awaitingRecommendations > 0 ? ` (${o.awaitingRecommendations})` : ''}
          </LinkButton>
        </div>
      </section>

      <GetAppPrompt />

      <SlowNote pending={overview.isPending || recent.isPending} label="Loading your overview" />
      <StaleNotice queries={[overview, recent]} />

      {failed ? (
        <QueryError error={overview.error} onRetry={() => void overview.refetch()} retrying={overview.isFetching} title="Your overview didn't load" />
      ) : null}

      {o?.globalStop ? (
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

      {o && practice ? (
        <>
          {/* Phones: one line with the details one tap away, so the money is in the first screen. */}
          <Disclosure
            className="ov-practice"
            summary={
              <span className="ov-practice__line">
                <FlaskConical className="ov-practice__icon" aria-hidden="true" />
                {practice}
              </span>
            }
          >
            <ul className="ov-practice__list">
              {o.mode === 'PAPER' ? <li>Every bet is practice. No real money is used and nothing is sent to a bookmaker.</li> : null}
              {o.dataSource === 'DEMO' ? <li>Clubs, players, bookmakers and prices are made up so you can try the app. They are not real.</li> : null}
            </ul>
          </Disclosure>
          {/* Tablets and desktops: both notes in full. */}
          <div className="ov-notices">
            {o.mode === 'PAPER' ? (
              <Notice tone="neutral" icon={<FlaskConical />} title="You are in paper mode">
                Every bet is practice. No real money is used.
              </Notice>
            ) : null}
            {o.dataSource === 'DEMO' ? (
              <Notice tone="neutral" icon={<Database />} title="This is demo data">
                Clubs, players, bookmakers and prices are made up so you can try the app. They are not real.
              </Notice>
            ) : null}
          </div>
        </>
      ) : null}

      <div className="ov-desk">
        {!failed ? (
          <Section title="Your money" className="ov-money">
            <MoneyFacts o={o} loading={overview.isPending} />
          </Section>
        ) : null}

        <Section title="Picks waiting for you" className="ov-desk__main" action={<MoreLink to="/picks">All picks</MoreLink>}>
          <LiquidGlass variant="card" className="f-panel ov-picks-panel">
            <PicksList transition={transition} />
            <p className="ov-picks__legend" aria-hidden="true">
              <span className="ov-legend ov-legend--ours">Our estimate</span>
              <span className="ov-legend ov-legend--price">The price</span>
            </p>
          </LiquidGlass>
        </Section>

        {!failed ? (
          <Section title="Data feeds" className="ov-feeds" description="Where the app gets lineups and prices." action={<MoreLink to="/health">System health</MoreLink>}>
            <LiquidGlass variant="card" className="f-panel">
              {overview.isPending ? (
                <ul className="f-rows" aria-busy="true" aria-label="Loading data feeds">
                  {Array.from({ length: 2 }, (_, i) => (
                    <li key={i} className="f-row" aria-hidden="true">
                      <div className="f-row__main">
                        <Skeleton width="70%" height="1rem" radius="4px" />
                        <Skeleton width="45%" height="0.875rem" radius="4px" />
                      </div>
                    </li>
                  ))}
                </ul>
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
        ) : null}
      </div>

      <ResponsibleGamblingNote variant="footer" />
    </PageStack>
  );
}

