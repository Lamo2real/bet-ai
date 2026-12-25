/**
 * What the ACCEPT BET sheet shows on each step: a title, the body and the action row. The state machine
 * (submit, polling, idempotency keys) stays in AcceptSheet; these only draw. Every step puts its actions
 * in the sheet's sticky footer, so the buttons never scroll away on one step and stay put on another.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CircleCheck, CircleHelp, CircleX, OctagonX, TriangleExclamationPoint } from 'lucide-react';
import type { BetIntent, Money, Recommendation } from '../../../api/types';
import { isStillSending } from '../../../api/hooks';
import { formatMoney, formatOdds } from '../../../lib/format';
import { useMotionPreference } from '../../../lib/motion/preference';
import { DUR } from '../../../lib/motion/tokens';
import { Button } from '../../ui/Button';
import { Spinner } from '../../ui/Spinner';
import { TickFigure } from '../../ui/TickFigure';
import { LinkButton } from '../common/Page';
import { ResponsibleGamblingNote } from '../common/ResponsibleGamblingNote';
import { BET_STATE_INFO, UNSURE_TEXT } from '../common/labels';
import { settingForBlockCode } from '../../settings/blockCodeSetting';
import { TableScroll } from '../common/TableScroll';
import { betTitle, returnForTerms } from './recFormat';

/** One attempt: the idempotency key and the exact figures the person agrees to. */
export interface Terms {
  key: string;
  odds: string;
  stake: Money;
}

/** Figures only, for display: the key of a new attempt is made when it is confirmed, never while drawing. */
export type Figures = Pick<Terms, 'odds' | 'stake'>;

export interface StepView {
  title: string;
  body: ReactNode;
  /** Goes in the sheet's sticky footer. */
  actions: ReactNode;
}

/** Block codes that mean a loss limit was reached (yours, or the per-provider cap). */
const LOSS_LIMIT_CODES = new Set(['DAILY_LOSS', 'PROVIDER_DAILY_LOSS_CAP']);

/** The one line that says whose money this is. The summary table carries the facts. */
function moneyLine(rec: Recommendation): string {
  return rec.mode === 'PAPER' ? 'Paper bet. No real money is used.' : `Real money will be taken from your ${rec.quote.bookmaker} account.`;
}

/**
 * What the bet pays back on these terms. For the pick as it was offered (stake and odds compared as
 * decimals) this is the server's own figure, so the sheet shows exactly what the card showed; only
 * changed terms are worked out here.
 */
function returnOf(rec: Recommendation, terms: Figures): Money | null {
  return returnForTerms(rec, terms.stake, terms.odds);
}

/** The reapproval lead says "Nothing was placed." exactly once (the API reason usually ends with it). */
export function withNothingPlaced(reason: string): string {
  const text = reason.trim();
  return /nothing was placed/i.test(text) ? text : `${text} Nothing was placed.`.trim();
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="accept-actions">{children}</div>;
}

function Summary({ rec, terms }: { rec: Recommendation; terms: Terms }) {
  const ret = returnOf(rec, terms);
  // Words wrap and read from the start; only the three figures sit right-aligned in tabular figures.
  return (
    <dl className="accept-summary">
      <div>
        <dt>The bet</dt>
        <dd>{betTitle(rec)}</dd>
      </div>
      <div>
        <dt>Match</dt>
        <dd>
          {rec.fixture.homeTeam} vs {rec.fixture.awayTeam}
        </dd>
      </div>
      <div>
        <dt>Bookmaker</dt>
        <dd>{rec.quote.bookmaker}</dd>
      </div>
      <div>
        <dt>Odds</dt>
        <dd className="accept-summary__figure">
          <TickFigure value={formatOdds(terms.odds)} decimal={terms.odds} frozen />
        </dd>
      </div>
      <div>
        <dt>Stake</dt>
        <dd className="accept-summary__figure">
          <TickFigure value={formatMoney(terms.stake)} decimal={terms.stake.amount} frozen />
        </dd>
      </div>
      <div>
        <dt>Pays back if it wins</dt>
        <dd className="accept-summary__figure">
          <TickFigure value={formatMoney(ret)} decimal={ret?.amount} frozen />
        </dd>
      </div>
    </dl>
  );
}

/**
 * A "Now" figure in the new terms table: rolls once from what you saw to the new value when the table
 * mounts, and always lands on the exact string. Screen readers get only the final value.
 */
function RollOnce({ from, to, decimalFrom, decimalTo }: { from: string; to: string; decimalFrom?: string; decimalTo?: string }) {
  const [shown, setShown] = useState({ value: from, decimal: decimalFrom });
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown({ value: to, decimal: decimalTo }));
    return () => cancelAnimationFrame(frame);
  }, [to, decimalTo]);
  return (
    <>
      <span className="visually-hidden">{to}</span>
      <span aria-hidden="true">
        <TickFigure value={shown.value} decimal={shown.decimal} />
      </span>
    </>
  );
}

/** False until the price-moved roll is over (at once under reduced motion). */
function useRollDone(): boolean {
  const reduced = useMotionPreference() === 'reduced';
  const [done, setDone] = useState(reduced);
  useEffect(() => {
    if (reduced) {
      setDone(true);
      return;
    }
    // One frame for the roll to start, then its --dur-base.
    const t = setTimeout(() => setDone(true), DUR.base + 32);
    return () => clearTimeout(t);
  }, [reduced]);
  return done;
}

function CompareTable({ rec, terms, newTerms }: { rec: Recommendation; terms: Figures; newTerms: Figures }) {
  const oldRet = returnOf(rec, terms);
  const newRet = returnOf(rec, newTerms);
  const rows = [
    { what: 'Odds', old: formatOdds(terms.odds), now: formatOdds(newTerms.odds), oldD: terms.odds, nowD: newTerms.odds },
    { what: 'Stake', old: formatMoney(terms.stake), now: formatMoney(newTerms.stake), oldD: terms.stake.amount, nowD: newTerms.stake.amount },
    { what: 'Pays back if it wins', old: formatMoney(oldRet), now: formatMoney(newRet), oldD: oldRet?.amount, nowD: newRet?.amount },
  ];
  return (
    <TableScroll label="Old and new terms">
      <table className="f-table accept-compare">
        <caption className="visually-hidden">Old and new terms</caption>
        <thead>
          <tr>
            <th scope="col">What</th>
            <th scope="col" className="num">
              You saw
            </th>
            <th scope="col" className="num">
              Now
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const changed = r.old !== r.now;
            return (
              <tr key={r.what}>
                <th scope="row">{r.what}</th>
                <td className="num figure">{r.old}</td>
                <td className={['num', 'figure', changed ? 'accept-compare__new' : ''].join(' ')}>
                  {changed ? <RollOnce from={r.old} to={r.now} decimalFrom={r.oldD} decimalTo={r.nowD} /> : r.now}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableScroll>
  );
}

/** The confirm control of a price change is in place from the first frame and takes a click once the roll is over. */
function ReapprovalActions({ onClose, onConfirm }: { onClose: () => void; onConfirm: () => void }) {
  const ready = useRollDone();
  return (
    <Actions>
      <Button variant="secondary" onClick={onClose}>
        No, leave it
      </Button>
      <Button variant="accept" size="md" onClick={onConfirm} disabled={!ready}>
        Yes, at the new price
      </Button>
    </Actions>
  );
}

export function confirmStep({ rec, terms, onCancel, onConfirm }: { rec: Recommendation; terms: Terms; onCancel: () => void; onConfirm: () => void }): StepView {
  const isPaper = rec.mode === 'PAPER';
  return {
    title: isPaper ? 'Place this paper bet?' : 'Place this real-money bet?',
    body: (
      <>
        <p className="accept-lead">{moneyLine(rec)}</p>
        <Summary rec={rec} terms={terms} />
        <p className="accept-note">
          Before placing it, we check the price and your limits again. If the price moved too much, nothing is placed and we ask you
          again.
        </p>
        <ResponsibleGamblingNote />
      </>
    ),
    actions: (
      <Actions>
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="accept" size="md" onClick={onConfirm}>
          {isPaper ? 'Yes, place paper bet' : 'Yes, place real bet'}
        </Button>
      </Actions>
    ),
  };
}

export function submittingStep(): StepView {
  return {
    title: 'Checking the price again...',
    body: (
      <div className="accept-status">
        <Spinner className="accept-status__spinner" />
        <p className="accept-lead">Please wait a moment and keep the app open.</p>
        <p className="accept-note">We make sure the price and your limits are still OK before anything is placed.</p>
      </div>
    ),
    actions: null,
  };
}

export function placedStep({ rec, intent, onClose }: { rec: Recommendation; intent: BetIntent; onClose: () => void }): StepView {
  const isPaper = intent.mode === 'PAPER';
  return {
    title: isPaper ? 'Paper bet placed' : 'Bet placed',
    body: (
      <div className="accept-status accept-status--positive" role="status">
        <CircleCheck className="accept-status__icon" aria-hidden="true" />
        <p className="accept-lead">
          {formatMoney(intent.stake)} on {betTitle(rec)} at odds {formatOdds(intent.acceptedOdds ?? intent.requestedOdds)}.
          {isPaper ? ' No real money was used.' : ''}
        </p>
        {intent.platformReference ? <p className="accept-note">Reference: {intent.platformReference}</p> : null}
      </div>
    ),
    actions: (
      <Actions>
        <LinkButton to="/bets" variant="secondary">
          See my bets
        </LinkButton>
        <Button variant="secondary" onClick={onClose}>
          Done
        </Button>
      </Actions>
    ),
  };
}

export function sendingStep({ intent, onClose }: { intent: BetIntent; onClose: () => void }): StepView {
  const isPaper = intent.mode === 'PAPER';
  const stillPolling = isStillSending(intent);
  return {
    title: isPaper ? 'Sending your paper bet' : 'Sending your bet',
    body: (
      <div className="accept-status" role="status">
        {stillPolling ? <Spinner className="accept-status__spinner" /> : <CircleHelp className="accept-status__icon" aria-hidden="true" />}
        <p className="accept-lead">
          Your OK is saved and the {isPaper ? 'paper bet' : 'real-money bet'} is being placed. This usually takes a few seconds.
          {isPaper ? ' No real money is used.' : ''}
        </p>
        <p className="accept-note">
          {stillPolling
            ? 'You can close this. The answer will show in My bets. It can never be placed twice.'
            : 'This is taking longer than usual. We check it before you can try again. The answer will show in My bets.'}
        </p>
      </div>
    ),
    actions: (
      <Actions>
        <LinkButton to="/bets?tab=waiting" variant="secondary">
          Open My bets
        </LinkButton>
        <Button variant="secondary" onClick={onClose}>
          Got it
        </Button>
      </Actions>
    ),
  };
}

export function refusedStep({ intent, onClose }: { intent: BetIntent; onClose: () => void }): StepView {
  return {
    title: intent.state === 'FAILED' ? 'Bet not placed' : 'The bookmaker said no',
    body: (
      <div className="accept-status accept-status--negative" role="alert">
        <CircleX className="accept-status__icon" aria-hidden="true" />
        <p className="accept-lead">{intent.stateReason ?? BET_STATE_INFO[intent.state].explain}</p>
        <p className="accept-note">No money was used.</p>
      </div>
    ),
    actions: (
      <Actions>
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      </Actions>
    ),
  };
}

/** SUBMISSION_UNKNOWN: the answer was unclear. Never says it was placed, never says it was not. */
export function unsureStep({ onClose }: { onClose: () => void }): StepView {
  return {
    title: UNSURE_TEXT.label,
    body: (
      <div className="accept-status accept-status--warning" role="alert">
        <CircleHelp className="accept-status__icon" aria-hidden="true" />
        <p className="accept-lead">{UNSURE_TEXT.explain}</p>
        <p className="accept-note">You will see the answer in My bets, under Needs attention, as soon as we know.</p>
      </div>
    ),
    actions: (
      <Actions>
        <LinkButton to="/bets?tab=problems" variant="secondary">
          Open My bets
        </LinkButton>
        <Button variant="secondary" onClick={onClose}>
          Got it
        </Button>
      </Actions>
    ),
  };
}

export function reapprovalStep({
  rec,
  terms,
  newTerms,
  reason,
  onClose,
  onConfirm,
}: {
  rec: Recommendation;
  terms: Terms;
  /** The new figures the server offers. */
  newTerms: Figures;
  reason: string;
  onClose: () => void;
  onConfirm: () => void;
}): StepView {
  return {
    title: 'The price changed. Still want it?',
    body: (
      <div className="accept-status" role="alert">
        <p className="accept-lead">
          <TriangleExclamationPoint className="accept-inline-icon" aria-hidden="true" /> {withNothingPlaced(reason)}
        </p>
        <CompareTable rec={rec} terms={terms} newTerms={newTerms} />
        <p className="accept-lead">{moneyLine(rec)}</p>
      </div>
    ),
    // Keyed by the new terms: a second price change starts the roll (and the wait) again.
    actions: <ReapprovalActions key={`${terms.key}-${newTerms.odds}-${newTerms.stake.amount}`} onClose={onClose} onConfirm={onConfirm} />,
  };
}

export function blockedStep({ reason, code, onClose }: { reason: string; code: string; onClose: () => void }): StepView {
  const setting = settingForBlockCode(code);
  return {
    title: 'This bet was not placed',
    body: (
      <div className="accept-status accept-status--negative">
        {/* Only the reason is the alert; the safer gambling note stays outside it. */}
        <div className="accept-status__alert" role="alert">
          <OctagonX className="accept-status__icon" aria-hidden="true" />
          <p className="accept-lead">{reason}</p>
          <p className="accept-note">Nothing was placed and no money was used.</p>
          {setting ? (
            <p className="accept-note">
              This comes from your setting:{' '}
              <Link to={setting.to} className="accept-setting-link">
                {setting.label}
                <ArrowRight aria-hidden="true" />
              </Link>
            </p>
          ) : null}
        </div>
        {LOSS_LIMIT_CODES.has(code) ? <ResponsibleGamblingNote /> : null}
      </div>
    ),
    actions: (
      <Actions>
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      </Actions>
    ),
  };
}

/**
 * The request failed. `maybeSent` (lost connection, server error, or a refused re-check) means the bet
 * may exist: the sheet says it is not sure and offers only a safe re-check with the same key.
 */
export function errorStep({
  message,
  maybeSent,
  onClose,
  onCheckAgain,
}: {
  message: string;
  maybeSent: boolean;
  onClose: () => void;
  onCheckAgain: () => void;
}): StepView {
  if (maybeSent) {
    return {
      title: UNSURE_TEXT.label,
      body: (
        <div className="accept-status accept-status--warning" role="alert">
          <CircleHelp className="accept-status__icon" aria-hidden="true" />
          <p className="accept-lead">We lost contact while sending. {UNSURE_TEXT.explain}</p>
          <p className="accept-note">Checking again is safe: it uses the same request, so it can never place the bet twice. ({message})</p>
        </div>
      ),
      actions: (
        <Actions>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button variant="primary" onClick={onCheckAgain}>
            Check again
          </Button>
        </Actions>
      ),
    };
  }
  return {
    title: 'This bet was not placed',
    body: (
      <div className="accept-status accept-status--negative" role="alert">
        <CircleX className="accept-status__icon" aria-hidden="true" />
        <p className="accept-lead">{message}</p>
        <p className="accept-note">Nothing was placed and no money was used.</p>
      </div>
    ),
    actions: (
      <Actions>
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      </Actions>
    ),
  };
}
