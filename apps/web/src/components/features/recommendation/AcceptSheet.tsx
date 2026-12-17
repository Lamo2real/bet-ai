/**
 * ACCEPT BET flow.
 *
 * 1. Confirm: says exactly what will happen, in plain words.
 * 2. Submitting: "Checking the price again..." (the server revalidates).
 * 3. Result: placed, still being sent (SUBMISSION_PENDING: on AWS a separate
 *    worker places the bet a moment later, so the sheet reads the bet again
 *    until it moves on), not sure yet (SUBMISSION_UNKNOWN), needs your OK again
 *    (NEEDS_REAPPROVAL, shows old vs new), or blocked (with the setting that
 *    caused it).
 *
 * Motion: the sheet enters as one block (16 px over 220 ms, LITE glass, then the refraction blooms;
 * on phones it stays LITE, for the frame budget)
 * and nothing inside it moves after it can be read. The figures you confirm are frozen. Only a price
 * change plays once: the new terms table rolls the changed digits when it mounts, and its confirm
 * control (present and placed from the first frame, never moved) takes a click once the roll is over.
 * There is no drag to dismiss.
 *
 * One idempotency key per attempt. A retry after a lost connection reuses the
 * same key, so the server can never create a second bet. New terms after a
 * re-approval are a new attempt with a new key.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CircleCheck, CircleHelp, CircleX, LoaderCircle, OctagonX, TriangleExclamationPoint } from 'lucide-react';
import type { AcceptOutcome, BetIntent, Money, Recommendation } from '../../../api/types';
import { SENDING_POLL_FOR_MS, isStillSending, useAcceptRecommendation, useBet } from '../../../api/hooks';
import { ApiClientError, errorMessage } from '../../../api/client';
import { formatMoney, formatOdds } from '../../../lib/format';
import { useMotionPreference } from '../../../lib/motion/preference';
import { DUR } from '../../../lib/motion/tokens';
import { BottomSheet } from '../../ui/BottomSheet';
import { useViewport } from '../../../app/useViewport';
import { Button } from '../../ui/Button';
import { TickFigure } from '../../ui/TickFigure';
import { newIdempotencyKey } from '../common/hooks';
import { ResponsibleGamblingNote } from '../common/ResponsibleGamblingNote';
import { BET_STATE_INFO, settingForBlockCode } from '../common/labels';
import { betTitle, returnFor, returnForTerms } from './recFormat';
import { TableScroll } from '../common/TableScroll';

interface Terms {
  key: string;
  odds: string;
  stake: Money;
}

type Step =
  | { kind: 'confirm'; terms: Terms }
  | { kind: 'submitting'; terms: Terms }
  | { kind: 'done'; terms: Terms; intent: BetIntent }
  | { kind: 'reapproval'; terms: Terms; reason: string; newOdds: string; newStake: Money }
  | { kind: 'blocked'; terms: Terms; reason: string; code: string }
  | { kind: 'error'; terms: Terms; message: string; maybeSent: boolean };

export type AcceptResultKind = 'placed' | 'sending' | 'unknown' | 'refused' | 'blocked' | 'reapproval' | 'error';

export interface AcceptSheetProps {
  rec: Recommendation;
  open: boolean;
  onClose: () => void;
  /** Told about every final result, so the card can lock itself (for example after "not sure yet"). */
  onResult?: (kind: AcceptResultKind) => void;
}

function initialTerms(rec: Recommendation): Terms {
  return { key: newIdempotencyKey(), odds: rec.quote.odds, stake: rec.proposedStake };
}

function intentResult(intent: BetIntent): AcceptResultKind {
  switch (intent.state) {
    case 'BOOKMAKER_ACCEPTED':
    case 'SETTLED':
    case 'VOIDED':
      return 'placed';
    case 'BOOKMAKER_REJECTED':
    case 'FAILED':
      return 'refused';
    case 'SUBMISSION_PENDING':
      return 'sending';
    default:
      return 'unknown';
  }
}

/** Block codes that mean a loss limit was reached (yours, or the per-provider cap). */
const LOSS_LIMIT_CODES = new Set(['DAILY_LOSS', 'PROVIDER_DAILY_LOSS_CAP']);

function isLossLimitCode(code: string): boolean {
  return LOSS_LIMIT_CODES.has(code);
}

function Summary({ rec, terms }: { rec: Recommendation; terms: Terms }) {
  // The API's own figure when these are the terms it priced, so the card, this sheet and My bets agree.
  const ret = returnForTerms(rec, terms.stake, terms.odds);
  // Words wrap and read from the start; only the three figures sit right-aligned in tabular mono.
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
          <TickFigure value={formatMoney(ret)} decimal={ret.amount} frozen />
        </dd>
      </div>
    </dl>
  );
}

/**
 * A "Now" figure in the new terms table: rolls once from what you saw to the new value when the table
 * mounts, and always lands on the exact string. Screen readers get only the final value.
 */
function RollOnce({ from, to, decimalFrom, decimalTo }: { from: string; to: string; decimalFrom: string; decimalTo: string }) {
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

/** The reapproval lead says "Nothing was placed." exactly once. */
export function withNothingPlaced(reason: string): string {
  const text = reason.trim();
  return /nothing was placed/i.test(text) ? text : `${text} Nothing was placed.`.trim();
}

function Reapproval({
  terms,
  newOdds,
  newStake,
  reason,
  isPaper,
}: {
  terms: Terms;
  newOdds: string;
  newStake: Money;
  reason: string;
  isPaper: boolean;
}) {
  const oldRet = returnFor(terms.stake, terms.odds);
  const newRet = returnFor(newStake, newOdds);
  const rows = [
    { what: 'Odds', old: formatOdds(terms.odds), now: formatOdds(newOdds), oldD: terms.odds, nowD: newOdds },
    { what: 'Stake', old: formatMoney(terms.stake), now: formatMoney(newStake), oldD: terms.stake.amount, nowD: newStake.amount },
    { what: 'Pays back if it wins', old: formatMoney(oldRet), now: formatMoney(newRet), oldD: oldRet.amount, nowD: newRet.amount },
  ];
  return (
    <div className="accept-status" role="alert">
      <p className="accept-lead">
        {/* The API reason already ends with "Nothing was placed.", so it is said once (added only if missing). */}
        <TriangleExclamationPoint className="accept-inline-icon" aria-hidden="true" /> {withNothingPlaced(reason)}
      </p>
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
      <p className="accept-lead">
        Place a {isPaper ? 'PAPER' : 'REAL-MONEY'} bet of <strong>{formatMoney(newStake)}</strong> at odds{' '}
        <strong>{formatOdds(newOdds)}</strong> instead? {isPaper ? 'No real money is used.' : ''}
      </p>
    </div>
  );
}

function ReapprovalActions({ onClose, onConfirm }: { onClose: () => void; onConfirm: () => void }) {
  const ready = useRollDone();
  return (
    <div className="accept-actions">
      <Button variant="secondary" onClick={onClose}>
        No, leave it
      </Button>
      <Button variant="accept" size="md" onClick={onConfirm} disabled={!ready}>
        Yes, at the new price
      </Button>
    </div>
  );
}

function Working() {
  const reduced = useMotionPreference() === 'reduced';
  if (reduced) {
    return (
      <span className="spinner spinner--static accept-status__working" aria-hidden="true">
        <span className="spinner__dots">
          <span />
          <span />
          <span />
        </span>
        <span className="spinner__word">Working</span>
      </span>
    );
  }
  return <LoaderCircle className="accept-status__spinner" aria-hidden="true" />;
}

export function AcceptSheet({ rec, open, onClose, onResult }: AcceptSheetProps) {
  const accept = useAcceptRecommendation();
  // Phones keep the settled sheet LITE: its refraction plus the bottom bar's cost 33 ms frames at 4x
  // CPU throttle right after it settled (budget 16.7). Tablets and desktops keep the bloom.
  const phone = useViewport() === 'phone';
  const [step, setStep] = useState<Step>(() => ({ kind: 'confirm', terms: initialTerms(rec) }));
  const busy = step.kind === 'submitting';
  const isPaper = rec.mode === 'PAPER';
  const onResultRef = useRef(onResult);
  onResultRef.current = onResult;

  // Every time the sheet opens is a fresh attempt with a fresh key. Set while rendering (not in an
  // effect), so opening commits the confirm step once instead of drawing the sheet twice.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setStep({ kind: 'confirm', terms: initialTerms(rec) });
  }

  // Still being sent: read the bet again (useBet polls while it is SUBMISSION_PENDING) and show the
  // real answer as soon as it is there. Only the server's state is shown, never a guess.
  const sendingId = step.kind === 'done' && intentResult(step.intent) === 'sending' ? step.intent.id : undefined;
  const polled = useBet(sendingId).data;
  useEffect(() => {
    if (!polled || step.kind !== 'done' || polled.id !== step.intent.id || polled.state === step.intent.state) return;
    setStep({ kind: 'done', terms: step.terms, intent: polled });
    onResultRef.current?.(intentResult(polled));
  }, [polled]);

  // The "still sending" wording depends on the clock, not only on data: a refetch that returns the
  // same SUBMISSION_PENDING bet causes no render. Render once more when the polling window ends, so
  // an open sheet stops the spinner and says it is taking longer than usual.
  const [, setWindowEnded] = useState(0);
  const sendingSince = sendingId !== undefined && step.kind === 'done' ? step.intent.updatedAtUtc : undefined;
  useEffect(() => {
    if (sendingSince === undefined) return;
    const left = Date.parse(sendingSince) + SENDING_POLL_FOR_MS - Date.now();
    if (!Number.isFinite(left) || left <= 0) return;
    const timer = setTimeout(() => setWindowEnded((n) => n + 1), left + 50);
    return () => clearTimeout(timer);
  }, [sendingSince]);

  /**
   * `recheck` is true for "Check again" after an unclear answer. The earlier request may have
   * placed the bet, so a refusal of the check (for example 429 Too many requests) says nothing
   * about it: the sheet stays on "Not sure yet" and never claims nothing was placed.
   */
  const submit = (terms: Terms, recheck = false) => {
    setStep({ kind: 'submitting', terms });
    accept
      .mutateAsync({
        id: rec.id,
        body: { idempotencyKey: terms.key, seenOdds: terms.odds, seenStake: terms.stake },
      })
      .then((res: AcceptOutcome) => {
        if (res.outcome === 'SUBMITTED') {
          setStep({ kind: 'done', terms, intent: res.betIntent });
          onResultRef.current?.(intentResult(res.betIntent));
        } else if (res.outcome === 'NEEDS_REAPPROVAL') {
          setStep({
            kind: 'reapproval',
            terms,
            reason: res.reason,
            newOdds: res.newOdds ?? terms.odds,
            newStake: res.newStake ?? terms.stake,
          });
          onResultRef.current?.('reapproval');
        } else {
          setStep({ kind: 'blocked', terms, reason: res.reason, code: res.code });
          onResultRef.current?.('blocked');
        }
      })
      .catch((err: unknown) => {
        // Lost connection or a server crash: the bet MAY have gone through.
        const maybeSent =
          recheck || !(err instanceof ApiClientError) || err.isNetwork || err.status >= 500 || err.code === 'BAD_RESPONSE';
        setStep({ kind: 'error', terms, message: errorMessage(err), maybeSent });
        onResultRef.current?.(maybeSent ? 'unknown' : 'error');
      });
  };

  const closeIfIdle = () => {
    if (!busy) onClose();
  };

  const paperWord = isPaper ? 'paper bet' : 'real-money bet';
  let title: string;
  let body: ReactNode;
  // The action row lives in the sheet's sticky footer: always visible while the summary scrolls.
  let actions: ReactNode = null;

  switch (step.kind) {
    case 'confirm': {
      title = isPaper ? 'Place this paper bet?' : 'Place this real-money bet?';
      body = (
        <>
          <p className="accept-lead">
            Place a {isPaper ? 'PAPER' : 'REAL-MONEY'} bet of <strong>{formatMoney(step.terms.stake)}</strong> on{' '}
            <strong>{betTitle(rec)}</strong> at odds <strong>{formatOdds(step.terms.odds)}</strong> with {rec.quote.bookmaker}.{' '}
            {isPaper ? 'No real money is used.' : `Real money will be taken from your ${rec.quote.bookmaker} account.`}
          </p>
          <Summary rec={rec} terms={step.terms} />
          <p className="accept-note">
            Before placing it, we check the price and your limits again. If the price moved too much, nothing is placed and we ask
            you again.
          </p>
          <ResponsibleGamblingNote />
        </>
      );
      actions = (
        <div className="accept-actions">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="accept" size="md" onClick={() => submit(step.terms)}>
            {isPaper ? 'Yes, place paper bet' : 'Yes, place real bet'}
          </Button>
        </div>
      );
      break;
    }
    case 'submitting': {
      title = 'Checking the price again...';
      body = (
        <div className="accept-status" role="status">
          <Working />
          <p className="accept-lead">Please wait a moment and keep the app open.</p>
          <p className="accept-note">We make sure the price and your limits are still OK before anything is placed.</p>
        </div>
      );
      break;
    }
    case 'done': {
      const kind = intentResult(step.intent);
      const intent = step.intent;
      const mode = intent.mode;
      if (kind === 'placed') {
        title = mode === 'PAPER' ? 'PAPER BET PLACED' : 'BET ACCEPTED';
        body = (
          <div className="accept-status accept-status--positive" role="status">
            <CircleCheck className="accept-status__icon" aria-hidden="true" />
            <p className="accept-big">{title}</p>
            <p className="accept-lead">
              {formatMoney(intent.stake)} on {betTitle(rec)} at odds {formatOdds(intent.acceptedOdds ?? intent.requestedOdds)}.
              {mode === 'PAPER' ? ' No real money was used.' : ''}
            </p>
            {intent.platformReference ? <p className="accept-note">Reference: {intent.platformReference}</p> : null}
            <div className="accept-actions">
              <Link className="btn btn--secondary btn--md" to="/bets">
                <span className="btn__label">See my bets</span>
              </Link>
              <Button variant="primary" onClick={onClose}>
                Done
              </Button>
            </div>
          </div>
        );
      } else if (kind === 'sending') {
        const stillPolling = isStillSending(intent);
        title = isPaper ? 'Sending your paper bet' : 'Sending your bet';
        body = (
          <div className="accept-status" role="status">
            {stillPolling ? <Working /> : <CircleHelp className="accept-status__icon" aria-hidden="true" />}
            <p className="accept-big">{BET_STATE_INFO.SUBMISSION_PENDING.label}</p>
            <p className="accept-lead">
              Your OK is saved and the {paperWord} is being placed. This usually takes a few seconds.
              {mode === 'PAPER' ? ' No real money is used.' : ''}
            </p>
            <p className="accept-note">
              {stillPolling
                ? 'You can close this. The answer will show in My bets. It can never be placed twice.'
                : 'This is taking longer than usual. We check it before you can try again. The answer will show in My bets.'}
            </p>
            <div className="accept-actions">
              <Link className="btn btn--secondary btn--md" to="/bets?tab=waiting">
                <span className="btn__label">Open My bets</span>
              </Link>
              <Button variant="primary" onClick={onClose}>
                Got it
              </Button>
            </div>
          </div>
        );
      } else if (kind === 'refused') {
        title = intent.state === 'FAILED' ? 'Bet not placed' : 'The bookmaker said no';
        body = (
          <div className="accept-status accept-status--negative" role="alert">
            <CircleX className="accept-status__icon" aria-hidden="true" />
            <p className="accept-big">{BET_STATE_INFO[intent.state].label}</p>
            <p className="accept-lead">{intent.stateReason ?? BET_STATE_INFO[intent.state].explain}</p>
            <p className="accept-note">No money was used.</p>
            <div className="accept-actions">
              <Button variant="primary" onClick={onClose}>
                Close
              </Button>
            </div>
          </div>
        );
      } else {
        title = 'Not sure yet';
        body = (
          <div className="accept-status accept-status--warning" role="alert">
            <CircleHelp className="accept-status__icon" aria-hidden="true" />
            <p className="accept-big">Not sure yet</p>
            <p className="accept-lead">We're not sure yet if the bet went through. We'll check before you can try again.</p>
            <p className="accept-note">You will see the answer in My bets, under Problems, as soon as we know.</p>
            <div className="accept-actions">
              <Link className="btn btn--secondary btn--md" to="/bets?tab=problems">
                <span className="btn__label">Open My bets</span>
              </Link>
              <Button variant="primary" onClick={onClose}>
                Got it
              </Button>
            </div>
          </div>
        );
      }
      break;
    }
    case 'reapproval': {
      const next = step;
      title = 'The price changed. Still want it?';
      body = <Reapproval terms={next.terms} newOdds={next.newOdds} newStake={next.newStake} reason={next.reason} isPaper={isPaper} />;
      actions = (
        <ReapprovalActions
          key={`${next.terms.key}-${next.newOdds}-${next.newStake.amount}`}
          onClose={onClose}
          onConfirm={() => submit({ key: newIdempotencyKey(), odds: next.newOdds, stake: next.newStake })}
        />
      );
      break;
    }
    case 'blocked': {
      const setting = settingForBlockCode(step.code);
      title = 'This bet was not placed';
      body = (
        <div className="accept-status accept-status--negative">
          {/* Only the reason is the alert; the safer gambling note and Close stay outside it. */}
          <div className="accept-status__alert" role="alert">
            <OctagonX className="accept-status__icon" aria-hidden="true" />
            <p className="accept-big">Blocked by a safety rule</p>
            <p className="accept-lead">{step.reason}</p>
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
          {isLossLimitCode(step.code) ? <ResponsibleGamblingNote /> : null}
          <div className="accept-actions">
            <Button variant="primary" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      );
      break;
    }
    case 'error': {
      title = step.maybeSent ? 'Not sure yet' : 'This bet was not placed';
      body = step.maybeSent ? (
        <div className="accept-status accept-status--warning" role="alert">
          <CircleHelp className="accept-status__icon" aria-hidden="true" />
          <p className="accept-big">Not sure yet</p>
          <p className="accept-lead">
            We lost contact while sending. We're not sure yet if the {paperWord} went through. We'll check before you can try again.
          </p>
          <p className="accept-note">
            Checking again is safe: it uses the same request, so it can never place the bet twice. ({step.message})
          </p>
          <div className="accept-actions">
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
            <Button variant="primary" onClick={() => submit(step.terms, true)}>
              Check again
            </Button>
          </div>
        </div>
      ) : (
        <div className="accept-status accept-status--negative" role="alert">
          <CircleX className="accept-status__icon" aria-hidden="true" />
          <p className="accept-lead">{step.message}</p>
          <p className="accept-note">Nothing was placed and no money was used.</p>
          <div className="accept-actions">
            <Button variant="primary" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      );
      break;
    }
  }

  return (
    <BottomSheet open={open} onClose={closeIfIdle} title={title} className="accept-sheet" tintFloor="money" refract={phone ? 'never' : undefined} stickyFooter={actions ?? undefined}>
      <div className="accept-body" aria-live="polite">
        {body}
      </div>
    </BottomSheet>
  );
}
