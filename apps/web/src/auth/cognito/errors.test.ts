import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTH_ERRORS, mapError } from './errors';
import { CognitoError } from './idp';

const e = (code: string, message = '', status = 400) => new CognitoError(code, message, status);

afterEach(() => vi.unstubAllGlobals());

describe('mapError', () => {
  it.each([
    [e('NotAuthorizedException', 'Incorrect username or password.'), 'signIn', AUTH_ERRORS.wrongPassword],
    [e('UserNotFoundException', 'User does not exist.'), 'signIn', AUTH_ERRORS.wrongPassword],
    [e('NotAuthorizedException', 'Password attempts exceeded'), 'signIn', AUTH_ERRORS.tooMany],
    [e('LimitExceededException'), 'forgotRequest', AUTH_ERRORS.tooMany],
    [e('TooManyRequestsException'), 'signIn', AUTH_ERRORS.tooMany],
    [e('NotAuthorizedException', 'Temporary password has expired and must be reset by an administrator.'), 'signIn', AUTH_ERRORS.tempExpired],
    [e('NotAuthorizedException', 'Invalid session for the user, session is expired.'), 'newPassword', AUTH_ERRORS.sessionExpired],
    [e('CodeMismatchException'), 'forgotConfirm', AUTH_ERRORS.emailCodeWrong],
    [e('CodeMismatchException'), 'totp', AUTH_ERRORS.appCodeWrong],
    [e('ExpiredCodeException'), 'forgotConfirm', AUTH_ERRORS.codeExpired],
    [e('InvalidPasswordException'), 'newPassword', AUTH_ERRORS.invalidPassword],
    [e('NotAuthorizedException', 'Request not allowed due to security reasons.'), 'signIn', AUTH_ERRORS.blocked],
    [e('Network'), 'signIn', AUTH_ERRORS.offline],
    [e('Timeout'), 'signIn', AUTH_ERRORS.offline],
    [new TypeError('Failed to fetch'), 'signIn', AUTH_ERRORS.offline],
    [e('InternalErrorException', '', 500), 'signIn', AUTH_ERRORS.unknown],
    [new Error('boom'), 'signIn', AUTH_ERRORS.unknown],
    [e('NotAuthorizedException', 'something new Cognito says'), 'signIn', AUTH_ERRORS.wrongPassword],
  ] as const)('%s on %s', (err, step, message) => {
    expect(mapError(err, step).message).toBe(message);
  });

  it('sends a reset-required account to the reset step and an expired challenge back to sign in', () => {
    expect(mapError(e('PasswordResetRequiredException'), 'signIn').next).toBe('resetRequired');
    expect(mapError(e('NotAuthorizedException', 'Invalid session for the user, session is expired.'), 'totp').next).toBe('restart');
  });

  it('reset before the first sign-in (temporary password) gets its own message, not "something went wrong"', () => {
    const err = e('NotAuthorizedException', 'User password cannot be reset in the current state.');
    expect(mapError(err, 'forgotRequest').message).toBe(AUTH_ERRORS.resetTempFirst);
    expect(mapError(err, 'forgotConfirm').message).toBe(AUTH_ERRORS.resetTempFirst);
  });

  it('an unknown user on the reset email step names no field (that step has no code field)', () => {
    expect(mapError(e('UserNotFoundException'), 'forgotRequest').field).toBeUndefined();
  });

  it('says offline whenever the browser knows it is offline', () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(mapError(e('InternalErrorException', '', 500), 'signIn').message).toBe(AUTH_ERRORS.offline);
  });

  it('no message uses dashes as punctuation', () => {
    for (const m of Object.values(AUTH_ERRORS)) expect(m).not.toMatch(/[\u2013\u2014]|--/);
  });
});
