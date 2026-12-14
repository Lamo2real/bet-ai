/**
 * Bet intents as a table (desktops) or stacked cards (phones and tablets).
 * The result is the one strong status chip of a row (icon + word); the state is plain text with an
 * icon, said once. Figures (odds, stake, return) are mono tabular, right-aligned and on one baseline;
 * sub-labels sit in the headers. The full state history and the reference sit in an expander. Rows rise in once, on the first data of the session, never on refetch.
 */
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import Decimal from 'decimal.js';
import {
  Ban,
  ChevronDown,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleX,
  Flag,
  Hourglass,
  LoaderCircle,
  Send,
  TriangleExclamationPoint,
} from 'lucide-react';
import type { BetIntent, BetIntentState, BetView, Recommendation } from '../../../api/types';
import { formatMoney, formatOdds, formatPercent, timeAgo } from '../../../lib/format';
import { LiquidGlass } from '../../glass/LiquidGlass';
import { Disclosure } from '../../ui/Disclosure';
import { InfoTip } from '../../ui/InfoTip';
import { StatusChip } from '../../ui/StatusChip';
import { ModeChip } from '../common/ModeChips';
import { useNow, useTimeZone } from '../common/hooks';
import { BET_RESULT_INFO, BET_STATE_INFO } from '../common/labels';
import { formatClock } from '../recommendation/recFormat';
import '../common/features.css';
import './bets.css';

const STATE_ICON: Record<BetIntentState, ReactNode> = {
  CREATED: <CircleDashed aria-hidden="true" />,
  AWAITING_USER: <TriangleExclamationPoint aria-hidden="true" />,
  ACCEPTED_BY_USER: <CircleCheck aria-hidden="true" />,
  REVALIDATING: <LoaderCircle aria-hidden="true" />,
  SUBMISSION_PENDING: <Send aria-hidden="true" />,
  BOOKMAKER_ACCEPTED: <CircleCheck aria-hidden="true" />,
  BOOKMAKER_REJECTED: <CircleX aria-hidden="true" />,
  SUBMISSION_UNKNOWN: <CircleHelp aria-hidden="true" />,
  FAILED: <Ban aria-hidden="true" />,
  SETTLED: <Flag aria-hidden="true" />,
  VOIDED: <Hourglass aria-hidden="true" />,
};

export function BetStateChip({ state, size = 'sm' }: { state: BetIntentState; size?: 'sm' | 'md' }) {
  const info = BET_STATE_INFO[state];
  return <StatusChip tone={info.tone} label={info.label} icon={STATE_ICON[state]} size={size} title={info.explain} />;
}

/** The state as quiet text: icon + word, no chip. The result chip is the strong status of a row. */
export function BetStateText({ state }: { state: BetIntentState }) {
  const info = BET_STATE_INFO[state];
  return (
    <span className="bet-state" title={info.explain}>
      <span className="bet-state__icon">{STATE_ICON[state]}</span>
      <span>{info.label}</span>
    </span>
  );
}

/**
 * True when `value` differs from what it was on the first render. Used to cross-fade a chip that
 * changed on a refetch (and never on the first paint).
 */
function useChangedSinceMount(value: string): boolean {
  const first = useRef(value);
  return first.current !== value;
}

/**
 * Wraps a status that can change on a refetch. When it changes, the new one cross-fades in over
 * --dur-fast (keyed remount, opacity only). Nothing moves on the first paint.
 */
function Swap({ value, children }: { value: string; children: ReactNode }) {
  const changed = useChangedSinceMount(value);
  return (
    <span key={value} className={changed ? 'bets-swap' : undefined} data-value={value}>
      {children}
    </span>
  );
}

export function BetResultText({ bet }: { bet: BetIntent }) {
  if (!bet.result) {
    if (bet.state === 'BOOKMAKER_ACCEPTED') return <span className="muted">Waiting for the match</span>;
    return <span className="muted">No result</span>;
  }
  const info = BET_RESULT_INFO[bet.result] ?? { label: bet.result, tone: 'neutral' as const, explain: '' };
  return <StatusChip tone={info.tone} label={info.label} size="sm" title={info.explain} />;
}

/** Lists that already rose in this session: rows stagger on the first data only, never on refetch. */
const staggeredLists = new Set<string>();

/** Test helper. */
export function resetBetsStagger(): void {
  staggeredLists.clear();
}

/**
 * Longest first-load rise: the stagger cap (200 ms) plus one entrance (220 ms), with headroom.
 * After it the class comes off, so a row added by a refetch or a history row shown later never rises.
 */
const STAGGER_DONE_MS = 600;

function useFirstLoadStagger(key: string): boolean {
  const [play, setPlay] = useState(() => !staggeredLists.has(key));
  useEffect(() => {
    staggeredLists.add(key);
    if (!play) return;
    const t = window.setTimeout(() => setPlay(false), STAGGER_DONE_MS);
    return () => window.clearTimeout(t);
  }, [key, play]);
  return play;
}

type Overflow = 'none' | 'more' | 'end';

/**
 * Whether a horizontally scrolling box has more to the right. Drives the edge fade and the
 * "Scroll for more" hint, so a clipped column is never silent.
 */
export function useOverflowHint(ref: RefObject<HTMLElement | null>): Overflow {
  const [state, setState] = useState<Overflow>('none');
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => {
      const over = el.scrollWidth - el.clientWidth > 1;
      const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
      setState(!over ? 'none' : atEnd ? 'end' : 'more');
    };
    check();
    el.addEventListener('scroll', check, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener('scroll', check);
      ro?.disconnect();
    };
  }, [ref]);
  return state;
}

/** States whose reason sentence says something the row does not already say (a problem or a hold). */
const REASON_STATES: ReadonlySet<BetIntentState> = new Set<BetIntentState>([
  'AWAITING_USER',
  'BOOKMAKER_REJECTED',
  'SUBMISSION_UNKNOWN',
  'FAILED',
  'VOIDED',
]);

/** The state reason, only where it adds to the state, result and figures shown (said once per row). */
export function rowReason(bet: BetIntent): string | null {
  return bet.stateReason && REASON_STATES.has(bet.state) ? bet.stateReason : null;
}

/** What came back, or what could come back. */
export function returnText(bet: BetIntent): { value: string; note: string } {
  if (bet.payout) return { value: formatMoney(bet.payout), note: 'paid back' };
  if (bet.state === 'BOOKMAKER_ACCEPTED') return { value: formatMoney(bet.potentialReturn), note: 'if it wins' };
  if (bet.state === 'BOOKMAKER_REJECTED' || bet.state === 'FAILED') return { value: formatMoney({ ...bet.stake, amount: '0' }), note: 'no money used' };
  return { value: formatMoney(bet.potentialReturn), note: 'if placed and it wins' };
}

export function oddsText(bet: BetIntent): { value: string; note: string } {
  if (bet.acceptedOdds) return { value: formatOdds(bet.acceptedOdds), note: 'got' };
  return { value: formatOdds(bet.requestedOdds), note: 'asked for' };
}

export function BetHistory({ bet }: { bet: BetIntent }) {
  const timeZone = useTimeZone();
  const now = useNow();
  if (bet.history.length === 0) return <p className="muted">No steps recorded yet.</p>;
  return (
    <ol className="bet-history">
      {bet.history.map((h, i) => (
        <li key={`${h.atUtc}-${i}`} className="bet-history__item">
          <BetStateChip state={h.to} />
          <div className="bet-history__text">
            <p className="bet-history__time">
              {formatClock(h.atUtc, timeZone)} <span className="muted">({timeAgo(h.atUtc, now)})</span>
            </p>
            <p className="bet-history__reason">{h.reason ?? BET_STATE_INFO[h.to].explain}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Whole percent of a ratio, rounded half up: "0.0909" -> 9 (as a Decimal, never a JS number). */
function wholePercent(ratio: string): Decimal {
  return new Decimal(ratio).times(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
}

/**
 * The closing line of a finished bet in one plain sentence:
 * "Opening 2.30, you took 2.40, final 2.20: you beat the final price by 9%".
 * Null for bets that are not finished yet. The percentage is from your side: how much better (or
 * worse) your odds were than the final price (clv = your odds / final odds - 1).
 */
export function closingLineSentence(bet: BetView): string | null {
  if (bet.state !== 'SETTLED' && bet.state !== 'VOIDED') return null;
  if (bet.closingLineStatus === 'PENDING') return 'The final price for this bet has not been worked out yet.';
  if (bet.closingLineStatus === 'FAILED') return 'The final price for this bet could not be worked out.';
  if (!bet.closingOdds || !bet.clv) return 'No final price was recorded after you bet, so there is nothing to compare.';
  const took = bet.acceptedOdds ?? bet.requestedOdds;
  const prices = [
    ...(bet.openingOdds ? [`Opening ${formatOdds(bet.openingOdds)}`] : []),
    `you took ${formatOdds(took)}`,
    `final ${formatOdds(bet.closingOdds)}`,
  ].join(', ');
  const lead = prices.charAt(0).toUpperCase() + prices.slice(1);
  const pct = wholePercent(bet.clv);
  const size = formatPercent(new Decimal(bet.clv).abs(), { dp: 0 });
  if (pct.isPositive() && !pct.isZero()) return `${lead}: you beat the final price by ${size}`;
  if (pct.isNegative() && !pct.isZero()) return `${lead}: your odds were ${size} worse than the final price`;
  return `${lead}: you matched the final price`;
}

function fairSentence(bet: BetView): string | null {
  if (!bet.marginAtClose || !bet.fairClv) return null;
  const margin = formatPercent(bet.marginAtClose, { dp: 1 });
  const fair = new Decimal(bet.fairClv);
  const size = formatPercent(fair.abs(), { dp: 1 });
  const rounded = fair.times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP);
  const verdict = rounded.isZero()
    ? 'your odds matched the fair final price'
    : rounded.isPositive()
      ? `your odds were ${size} better than the fair final price`
      : `your odds were ${size} worse than the fair final price`;
  return `On this market the bookmaker's margin at the close was ${margin}. With the margin taken out, ${verdict}.`;
}

/** The compact closing line value row of a finished bet, with a plain-words explanation. */
export function ClosingLine({ bet }: { bet: BetView }) {
  const text = closingLineSentence(bet);
  if (!text) return null;
  const fair = fairSentence(bet);
  return (
    <p className="bet-clv" data-testid="bet-clv">
      <span className="bet-clv__text">{text}</span>
      <InfoTip title="Beating the final price" align="end" className="bet-clv__tip">
        <span className="infotip__short">
          Odds keep moving until kick-off as the market learns more. The final price just before kick-off is the market's
          best guess. This is called closing line value.
        </span>
        <span className="infotip__long">
          Getting better odds than the final price, again and again, is a sign the picks find value before results come in.
          It only counts if you beat it by more than the bookmaker's margin (the cut built into every price). One bet says
          little: look at the average over many bets.
        </span>
        {fair ? <span className="infotip__long">{fair}</span> : null}
      </InfoTip>
    </p>
  );
}

function BetTitle({ bet, rec, children }: { bet: BetIntent; rec?: Recommendation; children?: ReactNode }) {
  const text = rec ? `${rec.player.name}: ${rec.market.label}` : `Pick ${bet.recommendationId}`;
  return (
    <span className="bet-title">
      <Link to={`/picks/${encodeURIComponent(bet.recommendationId)}`} className="bet-title__link">
        {text}
      </Link>
      {rec ? (
        <span className="bet-title__sub">
          {rec.fixture.homeTeam} vs {rec.fixture.awayTeam}
        </span>
      ) : null}
      {children}
    </span>
  );
}

/** A right-aligned figure with an optional small note under it ("asked for", "if it wins"). */
function FigureCell({ value, note }: { value: string; note?: string }) {
  return (
    <>
      <span className="figure">{value}</span>
      {note ? <span className="bets-sub">{note}</span> : null}
    </>
  );
}

export interface BetsListProps {
  bets: BetView[];
  recs: ReadonlyMap<string, Recommendation>;
}

export function BetsTable({ bets, recs }: BetsListProps) {
  const [open, setOpen] = useState<string | null>(null);
  const timeZone = useTimeZone();
  const wrapRef = useRef<HTMLDivElement>(null);
  const overflow = useOverflowHint(wrapRef);
  const stagger = useFirstLoadStagger('bets-table');
  const cols = 7;
  return (
    <LiquidGlass variant="card" className="bets-table-panel">
      <div
        ref={wrapRef}
        className="f-table-wrap bets-table-wrap"
        data-overflow={overflow === 'none' ? undefined : overflow}
        // A box that scrolls sideways must be reachable by keyboard.
        tabIndex={overflow === 'none' ? undefined : 0}
        role={overflow === 'none' ? undefined : 'region'}
        aria-label={overflow === 'none' ? undefined : 'Your bets (scrolls sideways)'}
      >
        <table className="f-table bets-table" data-testid="bets-table">
          <caption className="visually-hidden">Your bets</caption>
          <thead>
            <tr>
              <th scope="col">Bet</th>
              <th scope="col">State</th>
              <th scope="col" className="num">
                Your odds
              </th>
              <th scope="col" className="num">
                Stake
              </th>
              <th scope="col">Result</th>
              <th scope="col" className="num">
                Return{' '}
                <span className="bets-sub">paid back</span>
              </th>
              <th scope="col">
                <span className="visually-hidden">History</span>
              </th>
            </tr>
          </thead>
          <tbody className={stagger ? 'enter-stagger' : undefined}>
            {bets.map((b, i) => {
              const isOpen = open === b.id;
              const odds = oddsText(b);
              const ret = returnText(b);
              const rowId = `bet-history-${b.id}`;
              const hasClv = closingLineSentence(b) !== null;
              const enter = { '--i': i } as CSSProperties;
              return (
                <Fragment key={b.id}>
                  <tr className={hasClv ? 'bets-row--has-clv' : undefined} style={enter}>
                    <th scope="row">
                      <BetTitle bet={b} rec={recs.get(b.recommendationId)}>
                        <span className="bet-title__sub">
                          {b.bookmaker}, updated {formatClock(b.updatedAtUtc, timeZone)}
                        </span>
                      </BetTitle>
                    </th>
                    <td>
                      <Swap value={b.state}>
                        <BetStateText state={b.state} />
                      </Swap>
                    </td>
                    <td className="num">
                      <FigureCell value={odds.value} note={odds.note === 'got' ? undefined : odds.note} />
                    </td>
                    <td className="num">
                      <FigureCell value={formatMoney(b.stake)} />
                    </td>
                    <td>
                      <Swap value={b.result ?? b.state}>
                        <BetResultText bet={b} />
                      </Swap>
                    </td>
                    <td className="num">
                      <FigureCell value={ret.value} note={ret.note === 'paid back' ? undefined : ret.note} />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="bets-expand"
                        aria-expanded={isOpen}
                        aria-controls={rowId}
                        onClick={() => setOpen(isOpen ? null : b.id)}
                      >
                        <span>History</span>
                        <ChevronDown aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                  {hasClv ? (
                    <tr className="bets-clv-row" style={enter}>
                      <td colSpan={cols}>
                        <ClosingLine bet={b} />
                      </td>
                    </tr>
                  ) : null}
                  <tr id={rowId} hidden={!isOpen} className="bets-history-row">
                    <td colSpan={cols}>
                      <p className="bets-reason">
                        Reference: <span className="f-mono">{b.platformReference ?? 'None yet'}</span>
                      </p>
                      {b.stateReason ? <p className="bets-reason">{b.stateReason}</p> : null}
                      <BetHistory bet={b} />
                    </td>
                  </tr>
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {overflow !== 'none' ? (
        <p className="bets-scroll-hint" aria-hidden="true">
          {overflow === 'more' ? 'Scroll for more' : 'End of the table'}
        </p>
      ) : null}
    </LiquidGlass>
  );
}

export function BetCards({ bets, recs }: BetsListProps) {
  const stagger = useFirstLoadStagger('bet-cards');
  return (
    <ul className={['bet-cards', stagger ? 'enter-stagger' : ''].join(' ')} data-testid="bet-cards">
      {bets.map((b, i) => {
        const odds = oddsText(b);
        const ret = returnText(b);
        return (
          <li key={b.id} style={{ '--i': i } as CSSProperties}>
            <LiquidGlass as="article" variant="card" className="bet-card">
              <div className="bet-card__top">
                <Swap value={b.state}>
                  <BetStateText state={b.state} />
                </Swap>
                <Swap value={b.result ?? b.state}>
                  <BetResultText bet={b} />
                </Swap>
                <ModeChip mode={b.mode} />
              </div>
              <BetTitle bet={b} rec={recs.get(b.recommendationId)} />
              {rowReason(b) ? <p className="bets-reason">{rowReason(b)}</p> : null}
              <dl className="f-facts bet-card__facts">
                <div className="f-fact">
                  <dt className="f-fact__label">{odds.note === 'got' ? 'Your odds' : `Your odds (${odds.note})`}</dt>
                  <dd className="f-fact__value figure">{odds.value}</dd>
                </div>
                <div className="f-fact">
                  <dt className="f-fact__label">Stake</dt>
                  <dd className="f-fact__value figure">{formatMoney(b.stake)}</dd>
                </div>
                <div className="f-fact">
                  <dt className="f-fact__label">Return ({ret.note})</dt>
                  <dd className="f-fact__value figure">{ret.value}</dd>
                </div>
                <div className="f-fact">
                  <dt className="f-fact__label">Bookmaker</dt>
                  <dd className="f-fact__value">{b.bookmaker}</dd>
                </div>
                <div className="f-fact">
                  <dt className="f-fact__label">Reference</dt>
                  <dd className="f-fact__value f-mono">{b.platformReference ?? 'None yet'}</dd>
                </div>
              </dl>
              <ClosingLine bet={b} />
              <Disclosure summary="What happened" meta={`${b.history.length} ${b.history.length === 1 ? 'step' : 'steps'}`}>
                <BetHistory bet={b} />
              </Disclosure>
            </LiquidGlass>
          </li>
        );
      })}
    </ul>
  );
}
