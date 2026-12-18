/**
 * The in-app sign-in as a pure state machine (no I/O, no passwords). AuthScreens.tsx runs the calls
 * and dispatches what came back. Passwords never enter this state: they live in the inputs and the
 * one call that uses them. The challenge session lives here, in memory only, for its 3 minutes.
 */
import type { MappedError } from './cognito/errors';
import type { Challenge, TotpSetup } from './cognito/types';
import type { SignedOutNotice } from './session';

export type FlowStep = 'signIn' | 'newPassword' | 'totp' | 'mfaSetup' | 'forgotRequest' | 'forgotConfirm' | 'changed';

export type FlowNotice = SignedOutNotice | 'resetRequired';

export interface FlowState {
  step: FlowStep;
  email: string;
  challenge: Challenge | null;
  setup: TotpSetup | null;
  notice: FlowNotice;
  /** The last problem, shown on the current step. */
  error: MappedError | null;
  busy: boolean;
  /** When the last reset code was sent (ms), for the resend wait. */
  sentAt: number | null;
  /** The last step change went back (for the direction of the transition). */
  back: boolean;
}

export type FlowAction =
  | { type: 'email'; email: string }
  | { type: 'busy' }
  | { type: 'idle' }
  | { type: 'challenge'; challenge: Challenge }
  | { type: 'setup'; setup: TotpSetup }
  | { type: 'fail'; error: MappedError }
  | { type: 'forgot' }
  | { type: 'codeSent'; at: number }
  | { type: 'changed' }
  | { type: 'backToSignIn' };

const STEP_FOR: Record<Challenge['kind'], FlowStep> = { newPassword: 'newPassword', totp: 'totp', mfaSetup: 'mfaSetup' };

export function initialFlow(notice: SignedOutNotice = null, email = ''): FlowState {
  return { step: 'signIn', email, challenge: null, setup: null, notice, error: null, busy: false, sentAt: null, back: false };
}

export function flowReducer(state: FlowState, action: FlowAction): FlowState {
  switch (action.type) {
    case 'email':
      return { ...state, email: action.email };
    case 'busy':
      // Every submit starts here, so the email is trimmed once for every later call (iOS autofill can add a space).
      return { ...state, busy: true, error: null, email: state.email.trim() };
    case 'idle':
      return { ...state, busy: false };
    case 'challenge':
      return {
        ...state,
        step: STEP_FOR[action.challenge.kind],
        challenge: action.challenge,
        setup: null,
        busy: false,
        error: null,
        notice: null,
        back: false,
      };
    case 'setup':
      return { ...state, setup: action.setup, busy: false };
    case 'fail':
      if (action.error.next === 'restart') {
        return { ...initialFlow(null, state.email), error: { message: action.error.message }, back: true };
      }
      if (action.error.next === 'resetRequired') {
        return { ...state, step: 'forgotRequest', challenge: null, notice: 'resetRequired', error: null, busy: false, back: false };
      }
      return { ...state, error: action.error, busy: false };
    case 'forgot':
      return { ...state, email: state.email.trim(), step: 'forgotRequest', challenge: null, setup: null, notice: null, error: null, busy: false, back: false };
    case 'codeSent':
      return { ...state, step: 'forgotConfirm', sentAt: action.at, error: null, busy: false, notice: null, back: false };
    case 'changed':
      return { ...state, step: 'changed', challenge: null, error: null, busy: false, back: false };
    case 'backToSignIn':
      return { ...initialFlow(null, state.email), back: true };
  }
}
