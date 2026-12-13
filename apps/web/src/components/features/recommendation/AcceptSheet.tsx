/**
 * ACCEPT BET flow.
 *
 * 1. Confirm: says exactly what will happen, in plain words.
 * 2. Submitting: "Checking the price again..." (the server revalidates).
 * 3. Result: placed, not sure yet (SUBMISSION_UNKNOWN), needs your OK again
 *    (NEEDS_REAPPROVAL, shows old vs new), or blocked (with the setting that
 *    caused it).
 *
 * One idempotency key per attempt. A retry after a lost connection reuses the
 * same key, so the server can never create a second bet. New terms after a
 * re-approval are a new attempt with a new key.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CircleCheck, CircleHelp, CircleX, LoaderCircle, OctagonX, TriangleExclamationPoint } from 'lucide-react';
import type { AcceptOutcome, BetIntent, Money, Recommendation } from '../../../api/types';
import { useAcceptRecommendation } from '../../../api/hooks';
import { ApiClientError, errorMessage } from '../../../api/client';
import { formatMoney, formatOdds } from '../../../lib/format';
import { BottomSheet } from '../../ui/BottomSheet';
import { Button } from '../../ui/Button';
import { newIdempotencyKey } from '../common/hooks';
import { ResponsibleGamblingNote } from '../common/ResponsibleGamblingNote';
import { BET_STATE_INFO, settingForBlockCode } from '../common/labels';
import { betTitle, returnFor } from './recFormat';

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

export type AcceptResultKind = 'placed' | 'unknown' | 'refused' | 'blocked' | 'reapproval' | 'error';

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
  const ret = returnFor(terms.stake, terms.odds);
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
        <dd className="tabular">{formatOdds(terms.odds)}</dd>
      </div>
      <div>
        <dt>Stake</dt>
        <dd className="tabular">{formatMoney(terms.stake)}</dd>
      </div>
      <div>
        <dt>Pays back if it wins</dt>
        <dd className="tabular">{formatMoney(ret)}</dd>
      </div>
    </dl>
  );
}

export function AcceptSheet({ rec, open, onClose, onResult }: AcceptSheetProps) {
  const accept = useAcceptRecommendation();
  const [step, setStep] = useState<Step>(() => ({ kind: 'confirm', terms: initialTerms(rec) }));
  const busy = step.kind === 'submitting';
  const isPaper = rec.mode === 'PAPER';
  const onResultRef = useRef(onResult);
  onResultRef.current = onResult;

  // Every time the sheet opens is a fresh attempt with a fresh key.
  useEffect(() => {
    if (open) setStep({ kind: 'confirm', terms: initialTerms(rec) });
  }, [open]);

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
          <div className="accept-actions">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="accept" size="md" onClick={() => submit(step.terms)}>
              {isPaper ? 'Yes, place paper bet' : 'Yes, place real bet'}
            </Button>
          </div>
        </>
      );
      break;
    }
    case 'submitting': {
      title = 'Checking the price again...';
      body = (
        <div className="accept-status" role="status">
          <LoaderCircle className="accept-status__spinner" aria-hidden="true" />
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
      const oldRet = returnFor(step.terms.stake, step.terms.odds);
      const newRet = returnFor(step.newStake, step.newOdds);
      title = 'The price changed. Still want it?';
      body = (
        <div className="accept-status" role="alert">
          <p className="accept-lead">
            <TriangleExclamationPoint className="accept-inline-icon" aria-hidden="true" /> Nothing was placed. {step.reason}
          </p>
          <div className="f-table-wrap">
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
                <tr>
                  <th scope="row">Odds</th>
                  <td className="num">{formatOdds(step.terms.odds)}</td>
                  <td className={['num', step.newOdds !== step.terms.odds ? 'accept-compare__new' : ''].join(' ')}>{formatOdds(step.newOdds)}</td>
                </tr>
                <tr>
                  <th scope="row">Stake</th>
                  <td className="num">{formatMoney(step.terms.stake)}</td>
                  <td className={['num', step.newStake.amount !== step.terms.stake.amount ? 'accept-compare__new' : ''].join(' ')}>
                    {formatMoney(step.newStake)}
                  </td>
                </tr>
                <tr>
                  <th scope="row">Pays back if it wins</th>
                  <td className="num">{formatMoney(oldRet)}</td>
                  <td className={['num', newRet.amount !== oldRet.amount ? 'accept-compare__new' : ''].join(' ')}>{formatMoney(newRet)}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="accept-lead">
            Place a {isPaper ? 'PAPER' : 'REAL-MONEY'} bet of <strong>{formatMoney(step.newStake)}</strong> at odds{' '}
            <strong>{formatOdds(step.newOdds)}</strong> instead? {isPaper ? 'No real money is used.' : ''}
          </p>
          <div className="accept-actions">
            <Button variant="secondary" onClick={onClose}>
              No, leave it
            </Button>
            <Button
              variant="accept"
              size="md"
              onClick={() => submit({ key: newIdempotencyKey(), odds: step.newOdds, stake: step.newStake })}
            >
              Yes, at the new price
            </Button>
          </div>
        </div>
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
    <BottomSheet open={open} onClose={closeIfIdle} title={title} className="accept-sheet">
      <div className="accept-body" aria-live="polite">
        {body}
      </div>
    </BottomSheet>
  );
}
