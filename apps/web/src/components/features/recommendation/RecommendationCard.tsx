/**
 * One pick in the inbox. Concise by default: who, what, the price, our chance
 * vs the bookmaker's, how much we trust it, the stake, and two unmistakable
 * buttons. Everything else sits in expanders.
 */
import { useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CircleCheck, CircleHelp, Clock, Lightbulb, Lock, OctagonX, PauseCircle, RefreshCw, Timer } from 'lucide-react';
import type { Recommendation } from '../../../api/types';
import { useOverview, useRefreshRecommendations } from '../../../api/hooks';
import {
  formatKickoff,
  formatPercent,
  formatMoney,
  formatOdds,
  formatProbabilityPlain,
  formatRelative,
  timeAgo,
} from '../../../lib/format';
import { LiquidGlass } from '../../glass/LiquidGlass';
import { Button } from '../../ui/Button';
import { Disclosure } from '../../ui/Disclosure';
import { InfoTip } from '../../ui/InfoTip';
import { StatusChip } from '../../ui/StatusChip';
import { Meter } from '../common/Meter';
import { RecordChips } from '../common/ModeChips';
import { useNow, useTimeZone } from '../common/hooks';
import {
  CERTAINTY_INFO,
  MARKET_NAME,
  POSITION_NAME,
  RECOMMENDATION_STATUS_INFO,
  REJECT_REASONS,
  roleChangeText,
  settingForBlockCode,
} from '../common/labels';
import { AcceptSheet, type AcceptResultKind } from './AcceptSheet';
import { ModelDetails, TheNumbers, WhatCouldGoWrong, WhyWePicked } from './RecommendationSections';
import { UNDO_WINDOW_MS, setDeclineReason, sendDeclineNow, type PendingDecline } from './declineStore';
import { betTitle, matchTitle, probabilityPercent } from './recFormat';
import { useStickyBarActive } from './stickyBar';
import { useDecline } from './useDecline';
import './recommendation.css';

const CERTAINTY_ICON = {
  CONFIRMED: <CircleCheck aria-hidden="true" />,
  INFERRED: <Lightbulb aria-hidden="true" />,
  UNCERTAIN: <CircleHelp aria-hidden="true" />,
} as const;

export interface RecommendationCardProps {
  rec: Recommendation;
  /** Detail page: all expanders open and no "full details" link. */
  expanded?: boolean;
  className?: string;
}

function SkippedRow({ rec, pending, onUndo }: { rec: Recommendation; pending: PendingDecline; onUndo: () => void }) {
  const now = useNow();
  const left = Math.min(UNDO_WINDOW_MS / 1000, Math.max(0, Math.ceil((pending.sendAt - now.getTime()) / 1000)));
  return (
    <LiquidGlass
      as="article"
      variant="card"
      className="rec-skipped"
      aria-label={`Skipped: ${betTitle(rec)}`}
      // "A new version is ready" moves away from a skip that can still be undone (app/update).
      data-skip-pending={pending.sent ? undefined : ''}
    >
      <div className="rec-skipped__main">
        <StatusChip tone="neutral" label="Skipped" />
        <p className="rec-skipped__text" role="status">
          <strong>{betTitle(rec)}</strong>
          <span className="muted">{pending.sent ? ' No bet placed.' : ` No bet placed. You can undo for ${left} s.`}</span>
        </p>
        {!pending.sent ? (
          <Button variant="secondary" size="sm" onClick={onUndo}>
            Undo
          </Button>
        ) : null}
      </div>
      {!pending.sent ? (
        <fieldset className="rec-reasons">
          <legend className="rec-reasons__legend">Why? (optional, helps the picks get better)</legend>
          <div className="rec-reasons__chips">
            {REJECT_REASONS.map((r) => {
              const on = pending.reason === r.value;
              return (
                <button
                  key={r.value}
                  type="button"
                  className={['rec-reason', on ? 'is-on' : ''].join(' ')}
                  aria-pressed={on}
                  onClick={() => setDeclineReason(rec.id, on ? undefined : r.value)}
                >
                  {on ? <CircleCheck aria-hidden="true" /> : null}
                  {r.label}
                </button>
              );
            })}
          </div>
          {pending.reason ? (
            <Button variant="ghost" size="sm" onClick={() => sendDeclineNow(rec.id)}>
              Send now
            </Button>
          ) : null}
        </fieldset>
      ) : null}
    </LiquidGlass>
  );
}

export function RecommendationCard({ rec, expanded = false, className }: RecommendationCardProps) {
  const now = useNow();
  const timeZone = useTimeZone();
  const overview = useOverview();
  const titleId = useId();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [lockedUnknown, setLockedUnknown] = useState(false);
  const { decline, pending, undo } = useDecline(rec);
  const wrapRef = useRef<HTMLDivElement>(null);
  const barActive = useStickyBarActive(wrapRef, rec.id, !pending);
  const refreshPicks = useRefreshRecommendations();

  if (pending) return <SkippedRow rec={rec} pending={pending} onUndo={undo} />;

  const kickoff = formatKickoff(rec.fixture.kickoffUtc, timeZone, now);
  const expiresMs = new Date(rec.expiresAtUtc).getTime() - now.getTime();
  const expired = expiresMs <= 0;
  const soon = !expired && expiresMs < 10 * 60_000;
  const certainty = CERTAINTY_INFO[rec.matchRole.certainty];
  const change = roleChangeText(rec.player.usualPosition, rec.matchRole.position);
  const statusInfo = RECOMMENDATION_STATUS_INFO[rec.status];
  const globalStop = overview.data?.globalStop === true;
  const marketOpen = rec.quote.marketStatus === 'OPEN';
  const awaiting = rec.status === 'AWAITING_USER';
  const stopLink = settingForBlockCode('GLOBAL_STOP');

  // Why ACCEPT BET cannot be clicked, in plain words. First reason wins.
  let acceptBlock: { icon: ReactNode; text: ReactNode } | null = null;
  if (!awaiting)
    acceptBlock = {
      icon: <Lock aria-hidden="true" />,
      text: `${statusInfo.label}. ${statusInfo.explain}`,
    };
  else if (expired)
    acceptBlock = {
      icon: <Timer aria-hidden="true" />,
      text: 'This pick has expired. Prices may have changed, so it can no longer be accepted.',
    };
  else if (lockedUnknown)
    acceptBlock = {
      icon: <CircleHelp aria-hidden="true" />,
      text: "We're not sure yet if the bet went through. We'll check before you can try again.",
    };
  else if (globalStop)
    acceptBlock = {
      icon: <OctagonX aria-hidden="true" />,
      text: (
        <>Stop betting is on, so nothing can be placed. {stopLink ? <Link to={stopLink.to}>Change it in {stopLink.label}</Link> : null}</>
      ),
    };
  else if (!marketOpen)
    acceptBlock = {
      icon: <PauseCircle aria-hidden="true" />,
      text:
        rec.quote.marketStatus === 'SUSPENDED'
          ? 'The bookmaker has paused this bet for now. Try again in a moment.'
          : 'The bookmaker has closed this bet.',
    };

  const declineDisabled = !awaiting || expired || lockedUnknown;

  const onResult = (kind: AcceptResultKind) => {
    if (kind === 'unknown') setLockedUnknown(true);
  };

  const estimate = probabilityPercent(rec.estimatedProbability);
  const implied = probabilityPercent(rec.impliedProbability);

  return (
    <div className="rec-card-wrap" ref={wrapRef}>
      <LiquidGlass
        as="article"
        variant="card"
        className={['rec-card', expanded ? 'rec-card--expanded' : '', className ?? ''].join(' ')}
        aria-labelledby={titleId}
        data-status={rec.status}
        data-bar={barActive ? 'sticky' : 'rest'}
      >
        <header className="rec-card__top">
          <p className="rec-card__fixture">
            <span className="rec-card__competition">{rec.fixture.competition}</span>
            <span className="rec-card__match">{matchTitle(rec)}</span>
            <span className="rec-card__kickoff">
              <Clock aria-hidden="true" />
              <span>
                Kick-off {kickoff.absolute} <span className="muted">({kickoff.relative})</span>
              </span>
            </span>
          </p>
          <div className="rec-card__chips">
            {!awaiting ? <StatusChip tone={statusInfo.tone} label={statusInfo.label} size="sm" title={statusInfo.explain} /> : null}
            <RecordChips mode={rec.mode} dataSource={rec.dataSource} />
          </div>
        </header>

        <div className="rec-card__player">
          <h3 id={titleId} className="rec-card__name">
            {rec.player.name}
            <span className="rec-card__team">{rec.player.team}</span>
          </h3>
          <div className="rec-card__role">
            <span className="rec-card__pos">
              <span className="rec-card__pos-label">Usually</span>
              <span className="rec-card__pos-value">{POSITION_NAME[rec.player.usualPosition]}</span>
            </span>
            <ArrowRight className="rec-card__arrow" aria-hidden="true" />
            <span className="rec-card__pos rec-card__pos--today">
              <span className="rec-card__pos-label">This match</span>
              <span className="rec-card__pos-value">{POSITION_NAME[rec.matchRole.position]}</span>
            </span>
            <StatusChip
              tone={certainty.tone}
              label={certainty.label}
              icon={CERTAINTY_ICON[rec.matchRole.certainty]}
              size="sm"
              title={certainty.explain}
            />
          </div>
          {change ? <p className="visually-hidden">{change}.</p> : null}
          <p className="rec-card__headline">{rec.tacticalChange.headline}</p>
        </div>

        <div className="rec-card__bet">
          <div className="rec-card__bet-main">
            <span className="rec-card__label">The bet</span>
            <p className="rec-card__selection">{rec.market.label}</p>
            <p className="rec-card__market muted">
              {MARKET_NAME[rec.market.type]}
              {rec.market.line ? ` · line ${rec.market.line}` : ''} · {rec.player.name}
            </p>
          </div>
          <div className="rec-card__price">
            <span className="rec-card__label">
              Odds at {rec.quote.bookmaker} <InfoTip term="odds" align="end" />
            </span>
            <span className="rec-card__odds tabular">{formatOdds(rec.quote.odds)}</span>
          </div>
        </div>

        <div className="rec-card__chances">
          <Meter
            label="Chance it wins (our estimate)"
            extra={<InfoTip term="estimatedProbability" />}
            ariaLabel="Chance it wins (our estimate)"
            valueText={formatProbabilityPlain(rec.estimatedProbability)}
            percent={estimate}
            tone="accent"
          />
          <Meter
            label="Bookmaker's price implies"
            extra={<InfoTip term="impliedProbability" />}
            ariaLabel="Bookmaker's price implies"
            valueText={formatProbabilityPlain(rec.impliedProbability)}
            percent={implied}
            tone="plain"
          />
          <p className="rec-card__ev">
            <span>
              Expected return:{' '}
              <strong className="tabular">
                {formatPercent(rec.expectedValue, { dp: 0, signed: true })} per 1 {rec.proposedStake.currency}
              </strong>{' '}
              (estimate)
            </span>
            <InfoTip term="expectedValue" align="end" />
          </p>
        </div>

        <div className="rec-card__confidence">
          <Meter
            label="Confidence in this analysis"
            extra={<InfoTip term="confidence" />}
            ariaLabel="Confidence in this analysis"
            valueText={`${rec.confidence}/100`}
            percent={rec.confidence}
            tone="score"
            note="How much we trust our own numbers. It is not the chance of winning."
          />
        </div>

        <dl className="rec-card__money">
          <div>
            <dt>
              Stake <InfoTip term="stake" />
            </dt>
            <dd className="tabular">{formatMoney(rec.proposedStake)}</dd>
            <dd className="rec-card__estimate">estimate until accepted</dd>
            {rec.stakeExplanation ? (
              <dd className="rec-card__estimate rec-card__sized" data-testid="stake-explanation">
                {rec.stakeExplanation}
              </dd>
            ) : null}
          </div>
          <div>
            <dt>Pays back if it wins</dt>
            <dd className="tabular">{formatMoney(rec.potentialReturn)}</dd>
            <dd className="rec-card__estimate">estimate until accepted</dd>
          </div>
        </dl>

        <ul className="rec-card__meta">
          <li>
            <RefreshCw aria-hidden="true" />
            <span>
              Odds checked {timeAgo(rec.freshness.oddsCheckedAtUtc, now)}
              {rec.freshness.lineupAtUtc ? ` · lineup ${timeAgo(rec.freshness.lineupAtUtc, now)}` : ' · no lineup yet'}
              {rec.freshness.statsAtUtc ? ` · stats ${timeAgo(rec.freshness.statsAtUtc, now)}` : ''}
            </span>
          </li>
          <li className={expired ? 'is-expired' : soon ? 'is-soon' : ''}>
            <Timer aria-hidden="true" />
            <span>
              {expired ? 'Expired' : `Expires ${formatRelative(rec.expiresAtUtc, now)}`}
              <InfoTip term="recommendationExpiry" align="end" />
            </span>
          </li>
        </ul>

        {awaiting || acceptBlock ? (
          <div className="rec-card__decide">
            {acceptBlock ? (
              <p className="rec-card__blocked">
                {acceptBlock.icon}
                <span>{acceptBlock.text}</span>
              </p>
            ) : null}
            {awaiting ? (
              <div className="rec-card__actions">
                <Button variant="decline" block onClick={decline} disabled={declineDisabled} aria-describedby={titleId}>
                  Don't bet
                </Button>
                <Button
                  variant="accept"
                  block
                  onClick={() => setSheetOpen(true)}
                  disabled={acceptBlock !== null}
                  aria-describedby={titleId}
                >
                  Accept bet
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="rec-card__more">
          <Disclosure
            summary="Why we picked this"
            meta={`${rec.reasons.length} ${rec.reasons.length === 1 ? 'reason' : 'reasons'}`}
            defaultOpen={expanded}
          >
            <WhyWePicked rec={rec} />
          </Disclosure>
          <Disclosure
            summary="What could go wrong"
            meta={`${rec.risks.length} ${rec.risks.length === 1 ? 'risk' : 'risks'}`}
            defaultOpen={expanded}
          >
            <WhatCouldGoWrong rec={rec} />
          </Disclosure>
          <Disclosure summary="The numbers" defaultOpen={expanded}>
            <TheNumbers rec={rec} />
          </Disclosure>
          <Disclosure summary="Model details" defaultOpen={expanded}>
            <ModelDetails rec={rec} />
          </Disclosure>
        </div>

        {!expanded ? (
          <Link to={`/picks/${encodeURIComponent(rec.id)}`} className="rec-card__detail-link">
            Open full details and history
            <ArrowRight aria-hidden="true" />
          </Link>
        ) : null}

        <AcceptSheet rec={rec} open={sheetOpen} onClose={() => {
            setSheetOpen(false);
            refreshPicks();
          }}
          onResult={onResult} />
      </LiquidGlass>
    </div>
  );
}
