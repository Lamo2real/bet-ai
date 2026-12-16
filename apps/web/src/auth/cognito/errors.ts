import { CognitoError } from './idp';

/** Every message the sign-in screens can show. Plain words, no blame, what to do next. */
export const AUTH_ERRORS = {
  wrongPassword: "That email and password don't match. Try again or reset your password.",
  tooMany: 'Too many tries. Wait a few minutes, then try again.',
  tempExpired: 'Your temporary password has expired. Ask the administrator to send a new one.',
  sessionExpired: 'That took too long. Sign in again to continue.',
  emailCodeWrong: "That code isn't right. Check the email and try again.",
  appCodeWrong: "That code isn't right. Codes change every 30 seconds, so use the newest one.",
  codeExpired: 'That code has expired. Send a new code.',
  invalidPassword: "This password doesn't meet the rules above.",
  edgeSpace: 'Remove the space at the start or end of the password.',
  resetTempFirst: 'Sign in first with the temporary password from your invitation email. You can choose your own password straight after.',
  blocked: "We couldn't sign you in from here. Try again later or ask the administrator.",
  offline: "You're offline. Connect to the internet and try again.",
  unknown: 'Something went wrong on our side. Try again in a moment.',
} as const;

export type AuthStepName = 'signIn' | 'newPassword' | 'totp' | 'mfaSetup' | 'forgotRequest' | 'forgotConfirm';

export interface MappedError {
  message: string;
  /** The field the message belongs under, when it is about one field. */
  field?: 'password' | 'code' | 'newPassword';
  /** Where the flow should go instead of showing the message on this step. */
  next?: 'resetRequired' | 'restart';
}

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/**
 * Turns anything a Cognito call can throw into one plain message. "User not found" is shown exactly
 * like "wrong password" so nobody can find out which emails have an account (the app client also has
 * prevent_user_existence_errors on). Unknown NotAuthorized texts fall back to the wrong-password copy.
 */
export function mapError(err: unknown, step: AuthStepName): MappedError {
  if (isOffline()) return { message: AUTH_ERRORS.offline };
  if (!(err instanceof CognitoError)) {
    return err instanceof TypeError ? { message: AUTH_ERRORS.offline } : { message: AUTH_ERRORS.unknown };
  }
  const msg = err.message.toLowerCase();
  switch (err.code) {
    case 'Network':
    case 'Timeout':
      return { message: AUTH_ERRORS.offline };
    case 'NotAuthorizedException':
      if (msg.includes('attempts exceeded')) return { message: AUTH_ERRORS.tooMany };
      if (msg.includes('security')) return { message: AUTH_ERRORS.blocked };
      if (msg.includes('temporary password has expired')) return { message: AUTH_ERRORS.tempExpired };
      // ForgotPassword for someone still on the temporary password: "cannot be reset in the current state".
      if (msg.includes('current state')) return { message: AUTH_ERRORS.resetTempFirst };
      if (msg.includes('session')) return { message: AUTH_ERRORS.sessionExpired, next: 'restart' };
      if (step === 'signIn') return { message: AUTH_ERRORS.wrongPassword, field: 'password' };
      if (step === 'forgotConfirm' || step === 'forgotRequest') return { message: AUTH_ERRORS.unknown };
      return { message: AUTH_ERRORS.sessionExpired, next: 'restart' };
    case 'UserNotFoundException':
      if (step === 'signIn') return { message: AUTH_ERRORS.wrongPassword, field: 'password' };
      // The reset email step has no code field; the screens treat this as "code sent" (see AuthScreens).
      if (step === 'forgotRequest') return { message: AUTH_ERRORS.unknown };
      return { message: AUTH_ERRORS.emailCodeWrong, field: 'code' };
    case 'PasswordResetRequiredException':
      return { message: '', next: 'resetRequired' };
    case 'LimitExceededException':
    case 'TooManyRequestsException':
    case 'TooManyFailedAttemptsException':
      return { message: AUTH_ERRORS.tooMany };
    case 'CodeMismatchException':
      return step === 'totp' || step === 'mfaSetup'
        ? { message: AUTH_ERRORS.appCodeWrong, field: 'code' }
        : { message: AUTH_ERRORS.emailCodeWrong, field: 'code' };
    case 'ExpiredCodeException':
      if (step === 'totp' || step === 'mfaSetup') return { message: AUTH_ERRORS.sessionExpired, next: 'restart' };
      return { message: AUTH_ERRORS.codeExpired, field: 'code' };
    case 'InvalidPasswordException':
      return { message: AUTH_ERRORS.invalidPassword, field: 'newPassword' };
    case 'UserLambdaValidationException':
    case 'ForbiddenException':
      return { message: AUTH_ERRORS.blocked };
    case 'EnableSoftwareTokenMFAException':
      return { message: AUTH_ERRORS.appCodeWrong, field: 'code' };
    default:
      return { message: AUTH_ERRORS.unknown };
  }
}
