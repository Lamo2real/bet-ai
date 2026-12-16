/**
 * The parts of a pick card, layout only: the match line, the pick itself (player, role, the bet and its
 * odds), the stake, the decision bar and the expanders. RecommendationCard owns the state and wires them.
 */
import { memo, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode, type Ref } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CircleCheck,
  CircleHelp,
  Clock,
  Lightbulb,
  Lock,
  OctagonX,
  PauseCircle,
  RefreshCw,
  Timer,
} from 'lucide-react';
import type { FixtureSummary, Recommendation } from '../../../api/types';
import { formatKickoff, formatMoney, formatOdds, formatRelative, timeAgo } from '../../../lib/format';
import { Button } from '../../ui/Button';
import { Disclosure } from '../../ui/Disclosure';
import { InfoTip } from '../../ui/InfoTip';
import { StatusChip } from '../../ui/StatusChip';
import { FigureText, TickFigure } from '../../ui/TickFigure';
import { useNowEvery } from '../common/hooks';
import { CERTAINTY_INFO, POSITION_NAME, roleChangeText } from '../common/labels';
import type { SettingLink } from '../../settings/blockCodeSetting';
import * as Sections from './RecommendationSections';
import type { AcceptBlock, AcceptBlockKind } from './recFormat';

const CERTAINTY_ICON = {
  CONFIRMED: <CircleCheck aria-hidden="true" />,
  INFERRED: <Lightbulb aria-hidden="true" />,
  UNCERTAIN: <CircleHelp aria-hidden="true" />,
} as const;

const BLOCK_ICON: Record<AcceptBlockKind, ReactNode> = {
  status: <Lock aria-hidden="true" />,
  unsure: <CircleHelp aria-hidden="true" />,
  sending: <CircleHelp aria-hidden="true" />,
  stopped: <OctagonX aria-hidden="true" />,
  paused: <PauseCircle aria-hidden="true" />,
  closed: <PauseCircle aria-hidden="true" />,
};

// The heavy, pick-only parts are memoised: opening the accept sheet (card state) does not redraw them.
const WhyWePicked = memo(Sections.WhyWePicked);
const WhatCouldGoWrong = memo(Sections.WhatCouldGoWrong);
const TheNumbers = memo(Sections.TheNumbers);
const ModelDetails = memo(Sections.ModelDetails);

export interface PriceMove {
  /** The previous odds, formatted ("6.40"). */
  from: string;
  direction: 'up' | 'down';
  key: number;
}

/** "Kick-off Sat 30 Nov, 15:00 (in 2 h 10 min)". Its own small clock (30 s steps). */
function KickoffLine({ kickoffUtc, timeZone }: { kickoffUtc: string; timeZone: string }) {
  const now = useNowEvery(30_000);
  const kickoff = formatKickoff(kickoffUtc, timeZone, now);
  return (
    <span>
      Kick-off {kickoff.absolute} <span className="muted">({kickoff.relative})</span>
    </span>
  );
}

/**
 * Competition, match and kick-off. On the card of the detail page, and once above each match's picks
 * on the Picks page, so the same match line is never repeated card after card.
 */
export function MatchHeader({
  fixture,
  timeZone,
  titleRef,
  titleStyle,
  className,
  headingLevel,
}: {
  fixture: FixtureSummary;
  timeZone: string;
  titleRef?: Ref<HTMLSpanElement>;
  titleStyle?: CSSProperties;
  className?: string;
  /** Set where the line heads a group of picks (Picks), so a screen reader can jump between matches. */
  headingLevel?: number;
}) {
  return (
    <p
      className={['rec-card__fixture', className ?? ''].join(' ')}
      role={headingLevel !== undefined ? 'heading' : undefined}
      aria-level={headingLevel}
    >
      <span className="rec-card__competition">{fixture.competition}</span>
      <span className="rec-card__match" ref={titleRef} style={titleStyle}>
        {fixture.homeTeam} vs {fixture.awayTeam}
      </span>
      <span className="rec-card__kickoff">
        <Clock aria-hidden="true" />
        <KickoffLine kickoffUtc={fixture.kickoffUtc} timeZone={timeZone} />
      </span>
    </p>
  );
}

/** Where he usually plays and, only when it differs, where he plays in this match. */
function RoleLine({ rec }: { rec: Recommendation }) {
  const certainty = CERTAINTY_INFO[rec.matchRole.certainty];
  const chip = (
    <StatusChip tone={certainty.tone} label={certainty.label} icon={CERTAINTY_ICON[rec.matchRole.certainty]} size="sm" title={certainty.explain} />
  );
  const moved = roleChangeText(rec.player.usualPosition, rec.matchRole.position) !== null;
  return (
    <div className="rec-card__role">
      {moved ? (
        <>
          <span className="rec-card__pos">
            <span className="rec-card__pos-label">Usually</span>
            <span className="rec-card__pos-value">{POSITION_NAME[rec.player.usualPosition]}</span>
          </span>
          <ArrowRight className="rec-card__arrow" aria-hidden="true" />
          <span className="rec-card__pos rec-card__pos--today">
            <span className="rec-card__pos-label">This match</span>
            <span className="rec-card__pos-value">{POSITION_NAME[rec.matchRole.position]}</span>
          </span>
        </>
      ) : (
        <span className="rec-card__pos">
          <span className="rec-card__pos-label">Usual position</span>
          <span className="rec-card__pos-value">{POSITION_NAME[rec.matchRole.position]}</span>
        </span>
      )}
      {chip}
    </div>
  );
}

/** Who, the change in his role, the bet and its odds (with "Price went up from 6.40" for 3 s). */
export function PickSummary({
  rec,
  titleId,
  move,
  betRef,
  oddsRef,
  oddsStyle,
}: {
  rec: Recommendation;
  titleId: string;
  move: PriceMove | null;
  betRef: Ref<HTMLDivElement>;
  oddsRef: Ref<HTMLSpanElement>;
  oddsStyle?: CSSProperties;
}) {
  return (
    <>
      <div className="rec-card__player">
        <h3 id={titleId} className="rec-card__name">
          {rec.player.name}
          <span className="rec-card__team">{rec.player.team}</span>
        </h3>
        <RoleLine rec={rec} />
        <p className="rec-card__headline">{rec.tacticalChange.headline}</p>
      </div>

      <div className="rec-card__bet" ref={betRef}>
        <div className="rec-card__bet-main">
          <span className="rec-card__label">The bet</span>
          <p className="rec-card__selection">{rec.market.label}</p>
        </div>
        <div className="rec-card__price">
          <span className="rec-card__price-head" data-moved={move ? '' : undefined}>
            <span className="rec-card__label rec-card__price-label">
              Odds at {rec.quote.bookmaker} <InfoTip term="odds" align="end" />
            </span>
            {move ? (
              <span key={move.key} className={`rec-card__move rec-card__move--${move.direction}`} aria-hidden="true">
                {move.direction === 'up' ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />}
                Price went {move.direction} from {move.from}
              </span>
            ) : null}
          </span>
          <span className="rec-card__odds" ref={oddsRef} style={oddsStyle}>
            <TickFigure value={formatOdds(rec.quote.odds)} decimal={rec.quote.odds} announce />
          </span>
        </div>
      </div>
    </>
  );
}

/** Why the stake has its size, in plain words. The formula (Kelly) is in Model details. */
function stakeHint(rec: Recommendation): string | null {
  switch (rec.stakeCappedBy) {
    case 'MAX_STAKE_PER_BET':
      return 'Capped at your biggest single bet';
    case 'BANKROLL_PERCENT':
      return 'Capped at the share of your money one bet may use';
    case 'AVAILABLE_BALANCE':
      return 'Capped at the money you have available';
    default:
      return rec.stakeExplanation ? 'Sized by your bet rules' : null;
  }
}

/** Stake and what it pays back, with one caption for both: neither is final until the bet is placed. */
export function StakeBlock({ rec }: { rec: Recommendation }) {
  const hint = stakeHint(rec);
  return (
    <div className="rec-card__money">
      <dl className="rec-card__money-figures">
        <div>
          <dt>
            Stake <InfoTip term="stake" />
          </dt>
          <dd className="rec-card__figure figure">
            <FigureText value={formatMoney(rec.proposedStake)} />
          </dd>
          {hint ? (
            <dd className="rec-card__estimate" data-testid="stake-hint">
              {hint}
            </dd>
          ) : null}
        </div>
        <div>
          <dt>Pays back if it wins</dt>
          <dd className="rec-card__figure figure">
            <FigureText value={formatMoney(rec.potentialReturn)} />
          </dd>
        </div>
      </dl>
      <p className="rec-card__estimate">Estimates until you accept</p>
    </div>
  );
}

/** Freshness and the deadline. Their own small clock (15 s steps), so the card body stays still. */
export function CardMeta({ rec, expired }: { rec: Recommendation; expired: boolean }) {
  const now = useNowEvery(15_000);
  const expiresMs = new Date(rec.expiresAtUtc).getTime() - now.getTime();
  const soon = !expired && expiresMs < 10 * 60_000;
  const when = formatRelative(rec.expiresAtUtc, now);
  return (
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
          {expired ? `Ran out of time ${when === 'now' ? 'just now' : when}` : `Expires ${when}`}
          <InfoTip term="recommendationExpiry" align="end" />
        </span>
      </li>
    </ul>
  );
}

export interface DecisionBarProps {
  /** A waiting pick past its deadline: the buttons give way to one note. */
  ranOut: boolean;
  /** Draw Don't bet and Accept bet (the pick is still waiting for a decision). */
  awaiting: boolean;
  block: AcceptBlock | null;
  /** The settings page of Stop betting, for the 'stopped' block. */
  stopLink: SettingLink | null;
  declineDisabled: boolean;
  acceptDisabled: boolean;
  onDecline: () => void;
  onAccept: () => void;
  titleId: string;
  barRef: Ref<HTMLDivElement>;
}

/** Don't bet and Accept bet, or why Accept bet cannot be pressed. Nothing when there is nothing to decide. */
export function DecisionBar({ ranOut, awaiting, block, stopLink, declineDisabled, acceptDisabled, onDecline, onAccept, titleId, barRef }: DecisionBarProps) {
  if (!awaiting && !block) return null;
  return (
    <div className="rec-card__decide" ref={barRef}>
      {ranOut ? (
        // Expiry is a state, in place: no buttons, one note with a clock and the words.
        <p className="rec-card__ran-out">
          <Clock aria-hidden="true" />
          <span>
            <strong>Ran out of time.</strong> The price may have changed, so this pick can no longer be accepted. It leaves the list
            when you refresh it.
          </span>
        </p>
      ) : (
        <>
          {block ? (
            <p className="rec-card__blocked">
              {BLOCK_ICON[block.kind]}
              <span>
                {block.text}
                {block.kind === 'stopped' && stopLink ? (
                  <>
                    {' '}
                    <Link to={stopLink.to}>Change it in {stopLink.label}</Link>
                  </>
                ) : null}
              </span>
            </p>
          ) : null}
          {awaiting ? (
            <div className="rec-card__actions">
              <Button variant="decline" block onClick={onDecline} disabled={declineDisabled} aria-describedby={titleId}>
                Don't bet
              </Button>
              <Button variant="accept" block onClick={onAccept} disabled={acceptDisabled} aria-describedby={titleId}>
                Accept bet
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

/** The four expanders and, on a list card, the link to the full details. */
export function PickSections({
  rec,
  expanded,
  onOpenDetail,
}: {
  rec: Recommendation;
  expanded: boolean;
  onOpenDetail: (event: ReactMouseEvent<HTMLAnchorElement>) => void;
}) {
  return (
    <>
      <div className="rec-card__more">
        <Disclosure summary="Why we picked this" meta={`${rec.reasons.length} ${rec.reasons.length === 1 ? 'reason' : 'reasons'}`} defaultOpen={expanded}>
          <WhyWePicked rec={rec} />
        </Disclosure>
        <Disclosure summary="What could go wrong" meta={`${rec.risks.length} ${rec.risks.length === 1 ? 'risk' : 'risks'}`} defaultOpen={expanded}>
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
        <Link to={`/picks/${encodeURIComponent(rec.id)}`} className="rec-card__detail-link" viewTransition onClick={onOpenDetail}>
          Open full details and history
          <ArrowRight aria-hidden="true" />
        </Link>
      ) : null}
    </>
  );
}
