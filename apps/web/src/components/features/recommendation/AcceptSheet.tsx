/**
 * ACCEPT BET flow. This file holds the state machine; acceptSteps.tsx draws each step.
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
import { useEffect, useRef, useState } from 'react';
import type { AcceptOutcome, BetIntent, Money, Recommendation } from '../../../api/types';
import { SENDING_POLL_FOR_MS, useAcceptRecommendation, useBet } from '../../../api/hooks';
import { ApiClientError, errorMessage } from '../../../api/client';
import { BottomSheet } from '../../ui/BottomSheet';
import { useViewport } from '../../../app/useViewport';
import { newIdempotencyKey } from '../common/hooks';
import {
  blockedStep,
  confirmStep,
  errorStep,
  placedStep,
  reapprovalStep,
  refusedStep,
  sendingStep,
  submittingStep,
  unsureStep,
  type StepView,
  type Terms,
} from './acceptSteps';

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

export function AcceptSheet({ rec, open, onClose, onResult }: AcceptSheetProps) {
  const accept = useAcceptRecommendation();
  // Phones keep the settled sheet LITE: its refraction plus the bottom bar's cost 33 ms frames at 4x
  // CPU throttle right after it settled (budget 16.7). Tablets and desktops keep the bloom.
  const phone = useViewport() === 'phone';
  const [step, setStep] = useState<Step>(() => ({ kind: 'confirm', terms: initialTerms(rec) }));
  const busy = step.kind === 'submitting';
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

  let view: StepView;
  switch (step.kind) {
    case 'confirm':
      view = confirmStep({ rec, terms: step.terms, onCancel: onClose, onConfirm: () => submit(step.terms) });
      break;
    case 'submitting':
      view = submittingStep();
      break;
    case 'done': {
      const kind = intentResult(step.intent);
      if (kind === 'placed') view = placedStep({ rec, intent: step.intent, onClose });
      else if (kind === 'sending') view = sendingStep({ intent: step.intent, onClose });
      else if (kind === 'refused') view = refusedStep({ intent: step.intent, onClose });
      else view = unsureStep({ onClose });
      break;
    }
    case 'reapproval': {
      const next = step;
      view = reapprovalStep({
        rec,
        terms: next.terms,
        newTerms: { odds: next.newOdds, stake: next.newStake },
        reason: next.reason,
        onClose,
        // New terms are a new attempt: a new key, made only now that the person said yes to them.
        onConfirm: () => submit({ key: newIdempotencyKey(), odds: next.newOdds, stake: next.newStake }),
      });
      break;
    }
    case 'blocked':
      view = blockedStep({ reason: step.reason, code: step.code, onClose });
      break;
    case 'error':
      view = errorStep({ message: step.message, maybeSent: step.maybeSent, onClose, onCheckAgain: () => submit(step.terms, true) });
      break;
  }

  return (
    <BottomSheet
      open={open}
      onClose={closeIfIdle}
      title={view.title}
      className="accept-sheet"
      tintFloor="money"
      refract={phone ? 'never' : undefined}
      stickyFooter={view.actions ?? undefined}
    >
      <div className="accept-body" aria-live="polite">
        {view.body}
      </div>
    </BottomSheet>
  );
}
