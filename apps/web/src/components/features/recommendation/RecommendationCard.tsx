/**
 * One pick in the inbox. Concise by default: who, what, the price instrument (our chance against the
 * bookmaker's on one tick scale), how much we trust it, the stake, and two unmistakable buttons.
 * Everything else sits in expanders.
 *
 * Motion (design system 8): the card never moves on its own. DON'T BET morphs it into the skipped row
 * (one view transition, rec-{id}); an odds change rolls only the changed digits and says which way it
 * went for 3 seconds; a pick that runs out of time stays in place, dimmed, until the next refresh.
 */
import { memo, useCallback, useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Link } from 'react-router-dom';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Ban,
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
import type { Recommendation } from '../../../api/types';
import { useOverview, useRefreshRecommendations } from '../../../api/hooks';
import { formatKickoff, formatMoney, formatOdds, formatRelative, timeAgo } from '../../../lib/format';
import { decimalDirection } from '../../../lib/motion/decimalDiff';
import { LiquidGlass } from '../../glass/LiquidGlass';
import { Button } from '../../ui/Button';
import { Disclosure } from '../../ui/Disclosure';
import { InfoTip } from '../../ui/InfoTip';
import { StatusChip } from '../../ui/StatusChip';
import { hasFinePointer } from '../../../lib/motion/usePointerRim';
import { FigureText, TickFigure } from '../../ui/TickFigure';
import { TimeLeftLine } from '../../ui/TimeLeftLine';
import { Meter } from '../common/Meter';
import { RecordChips } from '../common/ModeChips';
import { useNow, useNowEvery, useTimeZone } from '../common/hooks';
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
import { PriceInstrument as PriceInstrumentImpl } from './PriceInstrument';
import * as Sections from './RecommendationSections';
import { UNDO_WINDOW_MS, setDeclineReason, sendDeclineNow, type PendingDecline } from './declineStore';
import { morphPicks, recTransitionName } from './listMorph';
import { betTitle, matchTitle } from './recFormat';
import { useMostVisibleCard, useStickyBarActive } from './stickyBar';
import { useDecline } from './useDecline';
import { holdSheet, releaseSheet } from './openSheets';
import './recommendation.css';

const CERTAINTY_ICON = {
  CONFIRMED: <CircleCheck aria-hidden="true" />,
  INFERRED: <Lightbulb aria-hidden="true" />,
  UNCERTAIN: <CircleHelp aria-hidden="true" />,
} as const;

// The heavy, pick-only parts are memoised: opening the accept sheet (card state) does not redraw them.
const PriceInstrument = memo(PriceInstrumentImpl);
const WhyWePicked = memo(Sections.WhyWePicked);
const WhatCouldGoWrong = memo(Sections.WhatCouldGoWrong);
const TheNumbers = memo(Sections.TheNumbers);
const ModelDetails = memo(Sections.ModelDetails);

/** How long "Price went up from 6.40" stays after an odds change. */
export const PRICE_MOVE_MS = 3_000;

export interface RecommendationCardProps {
  rec: Recommendation;
  /** Detail page: all expanders open, no "full details" link, and the shared view-transition names set. */
  expanded?: boolean;
  /**
   * Position in the pick list. List cards take turns at the list's single in-view refraction: it goes to
   * the most visible card (while it fills most of the screen and the page is not scrolling). Without
   * IntersectionObserver it stays on the first card. Cards outside the list never refract.
   */
  listIndex?: number;
  className?: string;
}

export interface PriceMove {
  /** The previous odds, formatted ("6.40"). */
  from: string;
  direction: 'up' | 'down';
  key: number;
}

/**
 * The last odds change of this pick, for PRICE_MOVE_MS. Direction comes from Decimal.cmp on the raw
 * decimal strings, never from JS numbers.
 */
export function usePriceMove(odds: string): PriceMove | null {
  const previous = useRef(odds);
  const counter = useRef(0);
  const [move, setMove] = useState<PriceMove | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = odds;
    if (before === odds) return;
    const direction = decimalDirection(before, odds);
    if (direction === 'same') return;
    counter.current += 1;
    setMove({ from: formatOdds(before), direction, key: counter.current });
    const t = setTimeout(() => setMove(null), PRICE_MOVE_MS);
    return () => clearTimeout(t);
  }, [odds]);
  return move;
}

/**
 * True from the moment the pick runs out of time. One timer at the deadline, no polling, so the card
 * body does not re-render on every clock tick.
 */
export function useRanOut(expiresAtUtc: string): boolean {
  const at = new Date(expiresAtUtc).getTime();
  const [ranOut, setRanOut] = useState(() => Number.isFinite(at) && at <= Date.now());
  useEffect(() => {
    if (!Number.isFinite(at)) return;
    const left = at - Date.now();
    if (left <= 0) {
      setRanOut(true);
      return;
    }
    setRanOut(false);
    // setTimeout caps at about 24.8 days; a pick never lives that long, but stay safe.
    const t = setTimeout(() => setRanOut(true), Math.min(left, 2_147_000_000));
    return () => clearTimeout(t);
  }, [at]);
  return ranOut;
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

/** Freshness and expiry lines. Their own small clock (15 s steps), so the card body stays still. */
function CardMeta({ rec, expired }: { rec: Recommendation; expired: boolean }) {
  const now = useNowEvery(15_000);
  const expiresMs = new Date(rec.expiresAtUtc).getTime() - now.getTime();
  const soon = !expired && expiresMs < 10 * 60_000;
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
          {expired ? `Closed ${formatRelative(rec.expiresAtUtc, now)}` : `Expires ${formatRelative(rec.expiresAtUtc, now)}`}
          <InfoTip term="recommendationExpiry" align="end" />
        </span>
      </li>
    </ul>
  );
}

/** The undo window in whole seconds, never more than 10 and never below 0. */
function secondsLeft(sendAt: number, nowMs: number): number {
  return Math.min(UNDO_WINDOW_MS / 1000, Math.max(0, Math.ceil((sendAt - nowMs) / 1000)));
}

function SkippedRow({ rec, pending, onUndo }: { rec: Recommendation; pending: PendingDecline; onUndo: () => void }) {
  const now = useNow();
  const left = secondsLeft(pending.sendAt, now.getTime());
  // Said once: the status region is filled after it mounts (so it is announced), then only changes
  // when undo closes. The per-second count is aria-hidden.
  const [opening] = useState(() => secondsLeft(pending.sendAt, Date.now()));
  const [spoken, setSpoken] = useState(false);
  useEffect(() => setSpoken(true), []);
  const sentence = pending.sent
    ? 'Undo is no longer possible.'
    : `No bet placed. Undo is open for ${opening} ${opening === 1 ? 'second' : 'seconds'}.`;
  return (
    <LiquidGlass
      as="article"
      variant="card"
      className="rec-skipped"
      aria-label={`Skipped: ${betTitle(rec)}`}
      data-sent={pending.sent ? '' : undefined}
      // "A new version is ready" moves away from a skip that can still be undone (app/update).
      data-skip-pending={pending.sent ? undefined : ''}
    >
      <div className="rec-skipped__main">
        <Ban className="rec-skipped__icon" aria-hidden="true" />
        <p className="rec-skipped__text">
          <strong>{betTitle(rec)}</strong>
          <span className="rec-skipped__state">
            No bet placed.
            {!pending.sent ? (
              <span aria-hidden="true">
                {' '}
                Undo for <span className="rec-skipped__secs figure">{left}</span> s.
              </span>
            ) : null}
          </span>
        </p>
        <p className="visually-hidden" role="status">
          {spoken ? sentence : ''}
        </p>
        {/* One slot: Undo while the window is open, then the word Skipped in the same place. */}
        <div className="rec-skipped__slot">
          {!pending.sent ? (
            <Button variant="secondary" size="sm" onClick={onUndo}>
              Undo
            </Button>
          ) : (
            <span className="rec-skipped__done">
              <CircleCheck aria-hidden="true" />
              Skipped
            </span>
          )}
        </div>
      </div>
      {!pending.sent ? <TimeLeftLine deadline={pending.sendAt} windowMs={UNDO_WINDOW_MS} className="rec-skipped__line" /> : null}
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

/** The list (or the detail page) the card sits in: the scope of the skip morph. */
function morphScope(wrap: HTMLElement | null): ParentNode | null {
  return wrap?.closest('.picks-list') ?? wrap?.parentElement ?? null;
}

/** How long the pick-to-detail names may stay on a list card before they are taken off regardless. */
const SHARED_NAME_MS = 1000;

/**
 * Take the shared view-transition names off again: once the route transition has finished, or (when the
 * navigation did not happen, or there is no transition) after SHARED_NAME_MS. A card that left the page
 * with the old route needs nothing.
 */
function clearSharedNames(els: (HTMLElement | null)[]): void {
  const clear = () => {
    for (const el of els) if (el?.isConnected) el.style.removeProperty('view-transition-name');
  };
  const timer = window.setTimeout(clear, SHARED_NAME_MS);
  // Chromium exposes the running transition; finish there as soon as it does.
  requestAnimationFrame(() => {
    const vt = (document as Document & { activeViewTransition?: { finished: Promise<unknown> } | null }).activeViewTransition;
    vt?.finished.finally(() => {
      window.clearTimeout(timer);
      clear();
    });
  });
}

interface AcceptSheetHandle {
  open: () => void;
}

/**
 * The accept sheet of one card. Its open state lives here, not in the card, so opening it redraws only
 * the sheet (the card, its figures and its meters stay as they are). It is rendered at the end of the
 * card whatever the card shows, so a pick that runs out of time or changes status while the sheet is
 * open never takes the sheet (or its result) away. The sheet is built on the first ACCEPT BET click
 * and then kept, so its exit can play; until then no card pays for it.
 */
const AcceptSheetHost = memo(function AcceptSheetHost({
  rec,
  onResult,
  handle,
}: {
  rec: Recommendation;
  onResult: (kind: AcceptResultKind) => void;
  handle: { current: AcceptSheetHandle | null };
}) {
  const [open, setOpen] = useState(false);
  const [built, setBuilt] = useState(false);
  const refreshPicks = useRefreshRecommendations();
  // While the sheet is open the picks list keeps this card, whatever a refetch says (openSheets.ts).
  useEffect(() => {
    if (!open) return;
    holdSheet(rec.id);
    return () => releaseSheet(rec.id);
  }, [open, rec.id]);
  handle.current = {
    open: () => {
      setBuilt(true);
      setOpen(true);
    },
  };
  if (!built) return null;
  return (
    <AcceptSheet
      rec={rec}
      open={open}
      onClose={() => {
        setOpen(false);
        refreshPicks();
      }}
      onResult={onResult}
    />
  );
});

function RecommendationCardImpl({ rec, expanded = false, listIndex, className }: RecommendationCardProps) {
  const timeZone = useTimeZone();
  const overview = useOverview();
  const titleId = useId();
  const [lockedUnknown, setLockedUnknown] = useState(false);
  // The bet is still being sent (queued on AWS): no second click until it has an answer.
  const [lockedSending, setLockedSending] = useState(false);
  const { decline, pending, undo } = useDecline(rec);
  const wrapRef = useRef<HTMLDivElement>(null);
  const betRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLSpanElement>(null);
  const oddsRef = useRef<HTMLSpanElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  const acceptSheet = useRef<AcceptSheetHandle | null>(null);
  const move = usePriceMove(rec.quote.odds);
  const expired = useRanOut(rec.expiresAtUtc);

  // The skipped row shows once the morph has run (the store is already updated before it starts).
  const [showSkipped, setShowSkipped] = useState(() => Boolean(pending));
  const undoing = useRef(false);
  const lastPending = useRef<PendingDecline | undefined>(pending);
  if (pending) lastPending.current = pending;
  if (!pending && showSkipped && !undoing.current) setShowSkipped(false);
  const rowPending = pending ?? (undoing.current ? lastPending.current : undefined);
  const skipped = showSkipped && rowPending !== undefined;

  const barActive = useStickyBarActive(wrapRef, rec.id, !skipped, betRef, barRef);
  // The one in-view refraction in the list goes to the card the reader is looking at (the most visible
  // one, handed over only when the page is at rest). The first card is only the fallback without
  // IntersectionObserver. Fine pointers only: on a phone a refracting card on screen doubled the scroll
  // frame cost (p95 16.8 ms to 33 ms at 390 x 844, 4x CPU throttle), the same budget call as the accept
  // sheet, which stays LITE on phones.
  const mostVisible = useMostVisibleCard(rec.id, listIndex === 0);
  const [finePointer] = useState(hasFinePointer);
  const heroInView = listIndex !== undefined && !expanded && finePointer && mostVisible;

  const onDecline = () =>
    decline(() => {
      const wrap = wrapRef.current;
      wrap?.setAttribute('data-morphing', '');
      void morphPicks(morphScope(wrap), () => flushSync(() => setShowSkipped(true))).finally(() =>
        wrap?.removeAttribute('data-morphing'),
      );
    });

  const onUndo = () => {
    // The store first, at once: the morph can never push an undo past the end of the window.
    if (!undo()) return;
    undoing.current = true;
    const wrap = wrapRef.current;
    wrap?.setAttribute('data-morphing', '');
    void morphPicks(morphScope(wrap), () => flushSync(() => setShowSkipped(false))).finally(() => {
      undoing.current = false;
      wrap?.removeAttribute('data-morphing');
    });
  };

  // Pick to detail: the match title, the odds and the DEMO chip travel to the detail page.
  // Names are set only for a plain primary click (a modified click opens a new tab and this page stays),
  // and are always taken off again, so they never join later route transitions or skip morphs.
  const onOpenDetail = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const parts: [HTMLElement | null, string][] = [
      [titleRef.current, 'title'],
      [oddsRef.current, 'odds'],
      [chipsRef.current, 'chips'],
    ];
    for (const [el, part] of parts) el?.style.setProperty('view-transition-name', recTransitionName(rec.id, part));
    clearSharedNames(parts.map(([el]) => el));
  };
  const sharedStyle = (part: string) => (expanded ? { viewTransitionName: recTransitionName(rec.id, part) } : undefined);

  // Stable (and above the early return, like every hook), so the memoised sheet host does not
  // redraw with the card.
  const onResult = useCallback((kind: AcceptResultKind) => {
    if (kind === 'unknown') setLockedUnknown(true);
    // Once the bet has an answer the "being sent" lock goes; an unclear answer keeps its own lock.
    setLockedSending(kind === 'sending');
  }, []);

  if (skipped && rowPending) {
    return (
      <div className="rec-card-wrap" ref={wrapRef} data-rec-id={rec.id}>
        <SkippedRow rec={rec} pending={rowPending} onUndo={onUndo} />
      </div>
    );
  }

  const certainty = CERTAINTY_INFO[rec.matchRole.certainty];
  const change = roleChangeText(rec.player.usualPosition, rec.matchRole.position);
  const statusInfo = RECOMMENDATION_STATUS_INFO[rec.status];
  const globalStop = overview.data?.globalStop === true;
  const marketOpen = rec.quote.marketStatus === 'OPEN';
  const awaiting = rec.status === 'AWAITING_USER';
  // A pick whose outcome is unclear keeps saying so; that note wins over running out of time.
  const ranOut = awaiting && expired && !lockedUnknown;
  const stopLink = settingForBlockCode('GLOBAL_STOP');

  // Why ACCEPT BET cannot be clicked, in plain words. First reason wins.
  let acceptBlock: { icon: ReactNode; text: ReactNode } | null = null;
  if (!awaiting)
    acceptBlock = {
      icon: <Lock aria-hidden="true" />,
      text: `${statusInfo.label}. ${statusInfo.explain}`,
    };
  else if (expired && !lockedUnknown)
    acceptBlock = {
      icon: <Timer aria-hidden="true" />,
      text: 'This pick ran out of time. Prices may have changed, so it can no longer be accepted.',
    };
  else if (lockedUnknown)
    acceptBlock = {
      icon: <CircleHelp aria-hidden="true" />,
      text: "We're not sure yet if the bet went through. We'll check before you can try again.",
    };
  else if (lockedSending)
    acceptBlock = {
      icon: <CircleHelp aria-hidden="true" />,
      text: 'Your bet is being sent. You will see the answer in My bets in a moment.',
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

  // Once a skip exists the card is leaving: for the frame or two before the morph swaps in the skipped
  // row, neither decision can be taken again (no second skip, no accept of a skipped pick).
  const leaving = pending !== undefined;
  const declineDisabled = !awaiting || expired || lockedUnknown || lockedSending || leaving;

  return (
    <div className="rec-card-wrap" ref={wrapRef} data-rec-id={rec.id}>
      <LiquidGlass
        as="article"
        variant="card"
        refract={heroInView ? 'in-view' : 'never'}
        className={['rec-card', expanded ? 'rec-card--expanded' : '', className ?? ''].join(' ')}
        aria-labelledby={titleId}
        data-status={rec.status}
        data-expired={ranOut ? '' : undefined}
        data-bar={barActive ? 'sticky' : 'rest'}
      >
        <header className="rec-card__top">
          <p className="rec-card__fixture">
            <span className="rec-card__competition">{rec.fixture.competition}</span>
            <span className="rec-card__match" ref={titleRef} style={sharedStyle('title')}>
              {matchTitle(rec)}
            </span>
            <span className="rec-card__kickoff">
              <Clock aria-hidden="true" />
              <KickoffLine kickoffUtc={rec.fixture.kickoffUtc} timeZone={timeZone} />
            </span>
          </p>
          <div className="rec-card__chips" ref={chipsRef} style={sharedStyle('chips')}>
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

        <div className="rec-card__bet" ref={betRef}>
          <div className="rec-card__bet-main">
            <span className="rec-card__label">The bet</span>
            <p className="rec-card__selection">{rec.market.label}</p>
            <p className="rec-card__market muted">
              {MARKET_NAME[rec.market.type]}
              {rec.market.line ? ` · line ${rec.market.line}` : ''} · {rec.player.name}
            </p>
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
            <span className="rec-card__odds" ref={oddsRef} style={sharedStyle('odds')}>
              <TickFigure value={formatOdds(rec.quote.odds)} decimal={rec.quote.odds} announce />
            </span>
          </div>
        </div>

        <PriceInstrument rec={rec} className="rec-card__chances" />

        <div className="rec-card__confidence">
          <Meter
            label="Confidence in this analysis"
            extra={<InfoTip term="confidence" />}
            ariaLabel="Confidence in this analysis"
            valueText={`${rec.confidence}/100`}
            percent={rec.confidence}
            tone="neutral"
            drawId={`confidence-${rec.id}`}
            index={1}
            note="How much we trust our own numbers. It is not the chance of winning."
          />
        </div>

        <dl className="rec-card__money">
          <div>
            <dt>
              Stake <InfoTip term="stake" />
            </dt>
            <dd className="rec-card__figure figure">
              <FigureText value={formatMoney(rec.proposedStake)} />
            </dd>
            <dd className="rec-card__estimate">estimate until accepted</dd>
            {rec.stakeExplanation ? (
              <dd className="rec-card__estimate rec-card__sized" data-testid="stake-explanation">
                {rec.stakeExplanation}
              </dd>
            ) : null}
          </div>
          <div>
            <dt>Pays back if it wins</dt>
            <dd className="rec-card__figure figure">
              <FigureText value={formatMoney(rec.potentialReturn)} />
            </dd>
            <dd className="rec-card__estimate">estimate until accepted</dd>
          </div>
        </dl>

        <CardMeta rec={rec} expired={expired} />

        {awaiting || acceptBlock ? (
          <div className="rec-card__decide" ref={barRef}>
            {ranOut ? (
              // Expiry is a state, in place: no buttons, one note with a clock and the words.
              <p className="rec-card__ran-out">
                <Clock aria-hidden="true" />
                <span>
                  <strong>Ran out of time.</strong> The price may have changed, so this pick can no longer be accepted. It leaves
                  the list when you refresh it.
                </span>
              </p>
            ) : (
              <>
                {acceptBlock ? (
                  <p className="rec-card__blocked">
                    {acceptBlock.icon}
                    <span>{acceptBlock.text}</span>
                  </p>
                ) : null}
                {awaiting ? (
                  <div className="rec-card__actions">
                    <Button variant="decline" block onClick={onDecline} disabled={declineDisabled} aria-describedby={titleId}>
                      Don't bet
                    </Button>
                    <Button
                      variant="accept"
                      block
                      onClick={() => acceptSheet.current?.open()}
                      disabled={acceptBlock !== null || leaving}
                      aria-describedby={titleId}
                    >
                      Accept bet
                    </Button>
                  </div>
                ) : null}
              </>
            )}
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
          <Link to={`/picks/${encodeURIComponent(rec.id)}`} className="rec-card__detail-link" viewTransition onClick={onOpenDetail}>
            Open full details and history
            <ArrowRight aria-hidden="true" />
          </Link>
        ) : null}

        <AcceptSheetHost rec={rec} onResult={onResult} handle={acceptSheet} />
      </LiquidGlass>
    </div>
  );
}

/**
 * Memoised: the list re-renders on every clock tick and refetch, but a card only re-renders when its
 * own pick (react-query keeps unchanged picks as the same object) or its own state changes.
 */
export const RecommendationCard = memo(RecommendationCardImpl);
