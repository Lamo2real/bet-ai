/**
 * Bet intents as a table (tablets, desktops) or stacked cards (phones).
 * State is always an icon + a word. The full state history sits in an expander.
 */
import { Fragment, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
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
import type { BetIntent, BetIntentState, Recommendation } from '../../../api/types';
import { formatMoney, formatOdds, timeAgo } from '../../../lib/format';
import { LiquidGlass } from '../../glass/LiquidGlass';
import { Disclosure } from '../../ui/Disclosure';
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

export function BetResultText({ bet }: { bet: BetIntent }) {
  if (!bet.result) {
    if (bet.state === 'BOOKMAKER_ACCEPTED') return <span className="muted">Waiting for the match</span>;
    return <span className="muted">No result</span>;
  }
  const info = BET_RESULT_INFO[bet.result] ?? { label: bet.result, tone: 'neutral' as const, explain: '' };
  return <StatusChip tone={info.tone} label={info.label} size="sm" title={info.explain} />;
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

function BetTitle({ bet, rec }: { bet: BetIntent; rec?: Recommendation }) {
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
    </span>
  );
}

export interface BetsListProps {
  bets: BetIntent[];
  recs: ReadonlyMap<string, Recommendation>;
}

export function BetsTable({ bets, recs }: BetsListProps) {
  const [open, setOpen] = useState<string | null>(null);
  const timeZone = useTimeZone();
  return (
    <LiquidGlass variant="card" className="bets-table-panel">
      <div className="f-table-wrap">
        <table className="f-table bets-table" data-testid="bets-table">
          <caption className="visually-hidden">Your bets</caption>
          <thead>
            <tr>
              <th scope="col">Bet</th>
              <th scope="col">State</th>
              <th scope="col">Bookmaker</th>
              <th scope="col" className="num">
                Odds
              </th>
              <th scope="col" className="num">
                Stake
              </th>
              <th scope="col">Result</th>
              <th scope="col" className="num">
                Return
              </th>
              <th scope="col">Reference</th>
              <th scope="col">
                <span className="visually-hidden">History</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {bets.map((b) => {
              const isOpen = open === b.id;
              const odds = oddsText(b);
              const ret = returnText(b);
              const rowId = `bet-history-${b.id}`;
              return (
                <Fragment key={b.id}>
                  <tr>
                    <th scope="row">
                      <BetTitle bet={b} rec={recs.get(b.recommendationId)} />
                      <span className="bet-title__sub">Updated {formatClock(b.updatedAtUtc, timeZone)}</span>
                    </th>
                    <td>
                      <BetStateChip state={b.state} />
                    </td>
                    <td>{b.bookmaker}</td>
                    <td className="num">
                      {odds.value}
                      <span className="bets-sub">{odds.note}</span>
                    </td>
                    <td className="num">{formatMoney(b.stake)}</td>
                    <td>
                      <BetResultText bet={b} />
                    </td>
                    <td className="num">
                      {ret.value}
                      <span className="bets-sub">{ret.note}</span>
                    </td>
                    <td className="f-mono bets-ref">{b.platformReference ?? <span className="muted">None yet</span>}</td>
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
                  <tr id={rowId} hidden={!isOpen} className="bets-history-row">
                    <td colSpan={9}>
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
    </LiquidGlass>
  );
}

export function BetCards({ bets, recs }: BetsListProps) {
  return (
    <ul className="bet-cards" data-testid="bet-cards">
      {bets.map((b) => {
        const odds = oddsText(b);
        const ret = returnText(b);
        return (
          <li key={b.id}>
            <LiquidGlass as="article" variant="card" className="bet-card">
              <div className="bet-card__top">
                <BetStateChip state={b.state} size="md" />
                <ModeChip mode={b.mode} />
              </div>
              <BetTitle bet={b} rec={recs.get(b.recommendationId)} />
              {b.stateReason ? <p className="bets-reason">{b.stateReason}</p> : null}
              <dl className="f-facts bet-card__facts">
                <div className="f-fact">
                  <dt className="f-fact__label">Odds ({odds.note})</dt>
                  <dd className="f-fact__value">{odds.value}</dd>
                </div>
                <div className="f-fact">
                  <dt className="f-fact__label">Stake</dt>
                  <dd className="f-fact__value">{formatMoney(b.stake)}</dd>
                </div>
                <div className="f-fact">
                  <dt className="f-fact__label">Return ({ret.note})</dt>
                  <dd className="f-fact__value">{ret.value}</dd>
                </div>
                <div className="f-fact">
                  <dt className="f-fact__label">Result</dt>
                  <dd className="f-fact__value">
                    <BetResultText bet={b} />
                  </dd>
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
