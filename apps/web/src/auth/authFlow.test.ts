import { describe, expect, it } from 'vitest';
import { flowReducer, initialFlow } from './authFlow';
import type { Challenge } from './cognito/types';

const ch = (kind: Challenge['kind']): Challenge => ({ kind, session: 's', username: 'uid', email: 'a@example.test' });

describe('flowReducer', () => {
  it('starts on sign in with the notice', () => {
    expect(initialFlow('signedOut')).toMatchObject({ step: 'signIn', notice: 'signedOut', busy: false });
  });

  it('moves to each challenge step and keeps no password anywhere', () => {
    let s = flowReducer(initialFlow(), { type: 'email', email: 'a@example.test' });
    s = flowReducer(s, { type: 'busy' });
    expect(s.busy).toBe(true);
    expect(flowReducer(s, { type: 'challenge', challenge: ch('newPassword') }).step).toBe('newPassword');
    expect(flowReducer(s, { type: 'challenge', challenge: ch('totp') }).step).toBe('totp');
    expect(flowReducer(s, { type: 'challenge', challenge: ch('mfaSetup') }).step).toBe('mfaSetup');
    expect(JSON.stringify(s)).not.toMatch(/password"/i);
  });

  it('an expired challenge goes back to sign in with the message, the email kept', () => {
    const s = flowReducer({ ...initialFlow(null, 'a@example.test'), step: 'totp', challenge: ch('totp') }, {
      type: 'fail',
      error: { message: 'That took too long. Sign in again to continue.', next: 'restart' },
    });
    expect(s).toMatchObject({ step: 'signIn', email: 'a@example.test', challenge: null, error: { message: 'That took too long. Sign in again to continue.' } });
  });

  it('reset required goes to the reset step with its notice', () => {
    const s = flowReducer(initialFlow(null, 'a@example.test'), { type: 'fail', error: { message: '', next: 'resetRequired' } });
    expect(s).toMatchObject({ step: 'forgotRequest', notice: 'resetRequired', email: 'a@example.test' });
  });

  it('forgot, code sent, changed, back', () => {
    let s = flowReducer(initialFlow(null, 'a@example.test'), { type: 'forgot' });
    expect(s.step).toBe('forgotRequest');
    s = flowReducer(s, { type: 'codeSent', at: 1000 });
    expect(s).toMatchObject({ step: 'forgotConfirm', sentAt: 1000 });
    s = flowReducer(s, { type: 'changed' });
    expect(s.step).toBe('changed');
    s = flowReducer(s, { type: 'backToSignIn' });
    expect(s).toMatchObject({ step: 'signIn', email: 'a@example.test', back: true });
  });

  it('trims the email once a submit starts and when going to reset', () => {
    expect(flowReducer(initialFlow(null, ' owner@example.test '), { type: 'busy' }).email).toBe('owner@example.test');
    expect(flowReducer(initialFlow(null, ' owner@example.test '), { type: 'forgot' }).email).toBe('owner@example.test');
    // Typing keeps what was typed (so the caret does not jump).
    expect(flowReducer(initialFlow(), { type: 'email', email: 'a ' }).email).toBe('a ');
  });

  it('a plain failure stays on the step and stops being busy', () => {
    const s = flowReducer({ ...initialFlow(), busy: true }, { type: 'fail', error: { message: 'x', field: 'password' } });
    expect(s).toMatchObject({ step: 'signIn', busy: false, error: { message: 'x', field: 'password' } });
  });
});
