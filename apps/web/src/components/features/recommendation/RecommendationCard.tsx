/**
 * One pick. Concise by default: who, what, the price instrument (our chance against the bookmaker's on
 * one tick scale), how much we trust it, the stake, and two unmistakable buttons. Everything else sits
 * in expanders. The parts are drawn by cardParts.tsx; this file holds the card's state.
 *
 * Motion (design system 8): the card never moves on its own. DON'T BET morphs it into the skipped row
 * (one view transition, rec-{id}); an odds change rolls only the changed digits and says which way it
 * went for 3 seconds; a pick that runs out of time stays in place, dimmed, until the next refresh.
 */
import { memo, useCallback, useEffect, useId, useImperativeHandle, useRef, useState, type MouseEvent as ReactMouseEvent, type Ref } from 'react';
import type { Recommendation } from '../../../api/types';
import { useOverview, useRefreshRecommendations } from '../../../api/hooks';
import { formatOdds } from '../../../lib/format';
import { decimalDirection } from '../../../lib/motion/decimalDiff';
import { hasFinePointer } from '../../../lib/motion/usePointerRim';
import { LiquidGlass } from '../../glass/LiquidGlass';
import { InfoTip } from '../../ui/InfoTip';
import { StatusChip } from '../../ui/StatusChip';
import { Meter } from '../common/Meter';
import { RecordChips } from '../common/ModeChips';
import { useTimeZone } from '../common/hooks';
import { RECOMMENDATION_STATUS_INFO } from '../common/labels';
import { settingForBlockCode } from '../../settings/blockCodeSetting';
import { AcceptSheet, type AcceptResultKind } from './AcceptSheet';
import { CardMeta, DecisionBar, MatchHeader, PickSections, PickSummary, StakeBlock, type PriceMove } from './cardParts';
import { nameSharedParts, recTransitionName } from './listMorph';
import { PriceInstrument as PriceInstrumentImpl } from './PriceInstrument';
import { acceptBlockReason } from './recFormat';
import { SkippedRow } from './SkippedRow';
import { useMostVisibleCard, useStickyBarActive } from './stickyBar';
import { useSkipMorph } from './useSkipMorph';
import { holdSheet, releaseSheet } from './openSheets';
import './recommendation.css';

const PriceInstrument = memo(PriceInstrumentImpl);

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
  /** False when the list shows the match once above its picks (Picks groups them by match). */
  showMatch?: boolean;
  className?: string;
}

/**
 * The last odds change of this pick, for PRICE_MOVE_MS. Direction comes from Decimal.cmp on the raw
 * decimal strings, never from JS numbers.
 */
function usePriceMove(odds: string): PriceMove | null {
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
function useRanOut(expiresAtUtc: string): boolean {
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
  ref,
}: {
  rec: Recommendation;
  onResult: (kind: AcceptResultKind) => void;
  ref: Ref<AcceptSheetHandle>;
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
  // The setters are stable, so the handle is made once.
  useImperativeHandle(ref, () => ({
    open: () => {
      setBuilt(true);
      setOpen(true);
    },
  }), []);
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

/**
 * On Picks the match line is drawn once, above the first pick of the match (showMatch is false on the
 * cards). The title that travels to the detail page is then that group line: walk back from this
 * card's list item to the item that opens its match.
 */
function groupMatchTitle(wrap: HTMLElement | null): HTMLElement | null {
  let item = wrap?.closest('.picks-list__item') ?? null;
  while (item && !item.classList.contains('picks-list__item--match')) item = item.previousElementSibling;
  return item?.querySelector<HTMLElement>('.rec-card__match') ?? null;
}

function RecommendationCardImpl({ rec, expanded = false, listIndex, showMatch = true, className }: RecommendationCardProps) {
  const timeZone = useTimeZone();
  const overview = useOverview();
  const titleId = useId();
  const [lockedUnknown, setLockedUnknown] = useState(false);
  // The bet is still being sent (queued on AWS): no second click until it has an answer.
  const [lockedSending, setLockedSending] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const betRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLSpanElement>(null);
  const oddsRef = useRef<HTMLSpanElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  const acceptSheet = useRef<AcceptSheetHandle>(null);
  const move = usePriceMove(rec.quote.odds);
  const expired = useRanOut(rec.expiresAtUtc);
  const { skippedRow, leaving, onDecline, onUndo } = useSkipMorph(wrapRef, rec);
  const skipped = skippedRow !== undefined;

  const barActive = useStickyBarActive(wrapRef, rec.id, !skipped, betRef, barRef);
  // The one in-view refraction in the list goes to the card the reader is looking at (the most visible
  // one, handed over only when the page is at rest). The first card is only the fallback without
  // IntersectionObserver. Fine pointers only: on a phone a refracting card on screen doubled the scroll
  // frame cost (p95 16.8 ms to 33 ms at 390 x 844, 4x CPU throttle), the same budget call as the accept
  // sheet, which stays LITE on phones.
  const mostVisible = useMostVisibleCard(rec.id, listIndex === 0);
  const [finePointer] = useState(hasFinePointer);
  const heroInView = listIndex !== undefined && !expanded && finePointer && mostVisible;

  // Pick to detail: the match title, the odds and the DEMO chip travel to the detail page. Named only
  // for a plain primary click (a modified click opens a new tab and this page stays).
  const onOpenDetail = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    nameSharedParts(rec.id, [
      [showMatch ? titleRef.current : groupMatchTitle(wrapRef.current), 'title'],
      [oddsRef.current, 'odds'],
      [chipsRef.current, 'chips'],
    ]);
  };
  const sharedStyle = (part: string) => (expanded ? { viewTransitionName: recTransitionName(rec.id, part) } : undefined);

  // Stable (and above the early return, like every hook), so the memoised sheet host does not
  // redraw with the card.
  const onResult = useCallback((kind: AcceptResultKind) => {
    if (kind === 'unknown') setLockedUnknown(true);
    // A definite answer (for example after Check again) ends the doubt. 'sending' and 'error' do not.
    else if (kind === 'placed' || kind === 'refused' || kind === 'blocked' || kind === 'reapproval') setLockedUnknown(false);
    // Once the bet has an answer the "being sent" lock goes; an unclear answer keeps its own lock.
    setLockedSending(kind === 'sending');
  }, []);

  if (skippedRow) {
    return (
      <div className="rec-card-wrap" ref={wrapRef} data-rec-id={rec.id}>
        <SkippedRow rec={rec} pending={skippedRow} onUndo={onUndo} />
      </div>
    );
  }

  const statusInfo = RECOMMENDATION_STATUS_INFO[rec.status];
  const awaiting = rec.status === 'AWAITING_USER';
  // A pick whose outcome is unclear keeps saying so; that note wins over running out of time.
  const ranOut = awaiting && expired && !lockedUnknown;
  const block = acceptBlockReason({
    status: rec.status,
    expired,
    lockedUnknown,
    lockedSending,
    globalStop: overview.data?.globalStop === true,
    marketStatus: rec.quote.marketStatus,
  });
  // Once a skip exists the card is leaving: for the frame or two before the morph swaps in the skipped
  // row, neither decision can be taken again (no second skip, no accept of a skipped pick). A pick past
  // its deadline can never be accepted, whatever else is true.
  const declineDisabled = !awaiting || expired || lockedUnknown || lockedSending || leaving;
  const acceptDisabled = block !== null || expired || leaving;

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
          {showMatch ? <MatchHeader fixture={rec.fixture} timeZone={timeZone} titleRef={titleRef} titleStyle={sharedStyle('title')} /> : null}
          <div className="rec-card__chips" ref={chipsRef} style={sharedStyle('chips')}>
            {!awaiting ? <StatusChip tone={statusInfo.tone} label={statusInfo.label} size="sm" title={statusInfo.explain} /> : null}
            <RecordChips mode={rec.mode} dataSource={rec.dataSource} />
          </div>
        </header>

        <PickSummary rec={rec} titleId={titleId} move={move} betRef={betRef} oddsRef={oddsRef} oddsStyle={sharedStyle('odds')} />

        <PriceInstrument rec={rec} className="rec-card__chances" />

        <div className="rec-card__confidence">
          <Meter
            label="Confidence"
            extra={<InfoTip term="confidence" />}
            ariaLabel="Confidence"
            valueText={`${rec.confidence}/100`}
            percent={rec.confidence}
            tone="neutral"
            drawId={`confidence-${rec.id}`}
            index={1}
          />
        </div>

        <StakeBlock rec={rec} />

        <CardMeta rec={rec} expired={expired} />

        <DecisionBar
          ranOut={ranOut}
          awaiting={awaiting}
          block={block}
          stopLink={block?.kind === 'stopped' ? settingForBlockCode('GLOBAL_STOP') : null}
          declineDisabled={declineDisabled}
          acceptDisabled={acceptDisabled}
          onDecline={onDecline}
          onAccept={() => acceptSheet.current?.open()}
          titleId={titleId}
          barRef={barRef}
        />

        <PickSections rec={rec} expanded={expanded} onOpenDetail={onOpenDetail} />

        <AcceptSheetHost rec={rec} onResult={onResult} ref={acceptSheet} />
      </LiquidGlass>
    </div>
  );
}

/**
 * Memoised: the list re-renders on every clock tick and refetch, but a card only re-renders when its
 * own pick (react-query keeps unchanged picks as the same object) or its own state changes.
 */
export const RecommendationCard = memo(RecommendationCardImpl);
