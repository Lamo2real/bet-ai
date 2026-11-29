/**
 * Bet intent state machine. The transition table matches
 * docs/ARCHITECTURE.md section 6 exactly. Illegal transitions throw.
 */
import type { BetIntent, BetIntentState } from './schemas.js';

/** Allowed next states for each state. Terminal states have none. */
export const BET_INTENT_TRANSITIONS: Readonly<Record<BetIntentState, readonly BetIntentState[]>> = Object.freeze({
  CREATED: ['AWAITING_USER'],
  AWAITING_USER: ['ACCEPTED_BY_USER'],
  ACCEPTED_BY_USER: ['REVALIDATING'],
  REVALIDATING: ['AWAITING_USER', 'FAILED', 'SUBMISSION_PENDING'],
  SUBMISSION_PENDING: ['BOOKMAKER_ACCEPTED', 'BOOKMAKER_REJECTED', 'SUBMISSION_UNKNOWN'],
  SUBMISSION_UNKNOWN: ['BOOKMAKER_ACCEPTED', 'BOOKMAKER_REJECTED', 'FAILED'],
  BOOKMAKER_ACCEPTED: ['SETTLED', 'VOIDED'],
  BOOKMAKER_REJECTED: [],
  FAILED: [],
  SETTLED: [],
  VOIDED: [],
});

/** States from which nothing can follow. */
export const TERMINAL_STATES: readonly BetIntentState[] = ['SETTLED', 'VOIDED', 'BOOKMAKER_REJECTED', 'FAILED'];

/**
 * States that block any new submission for the same recommendation.
 * SUBMISSION_UNKNOWN is the important one: a timeout may still have placed the
 * bet, so we must reconcile first and never retry blindly.
 */
export const RESUBMISSION_BLOCKING_STATES: readonly BetIntentState[] = [
  'SUBMISSION_PENDING',
  'SUBMISSION_UNKNOWN',
  'BOOKMAKER_ACCEPTED',
  'SETTLED',
];

export class IllegalTransitionError extends Error {
  readonly from: BetIntentState;
  readonly to: BetIntentState;
  constructor(from: BetIntentState, to: BetIntentState) {
    super(`A bet cannot go from ${from} to ${to}.`);
    this.name = 'IllegalTransitionError';
    this.from = from;
    this.to = to;
  }
}

export function canTransition(from: BetIntentState, to: BetIntentState): boolean {
  return BET_INTENT_TRANSITIONS[from].includes(to);
}

export function isTerminal(state: BetIntentState): boolean {
  return TERMINAL_STATES.includes(state);
}

export function blocksResubmission(state: BetIntentState): boolean {
  return RESUBMISSION_BLOCKING_STATES.includes(state);
}

/** The first history entry of every intent: nothing to CREATED. */
export function initialHistoryEntry(nowIso: string): BetIntent['history'][number] {
  return { from: null, to: 'CREATED', atUtc: nowIso, reason: null };
}

/**
 * Move an intent to a new state. Returns a NEW intent (the input is not
 * changed) with the state, reason, updated time and an appended history entry.
 * Throws IllegalTransitionError if the move is not in the table.
 */
export function transition(intent: BetIntent, to: BetIntentState, reason: string | null, nowIso: string): BetIntent {
  if (!canTransition(intent.state, to)) throw new IllegalTransitionError(intent.state, to);
  return {
    ...intent,
    state: to,
    stateReason: reason,
    updatedAtUtc: nowIso,
    history: [...intent.history, { from: intent.state, to, atUtc: nowIso, reason }],
  };
}
