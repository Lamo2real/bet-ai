/**
 * The password rules of the Cognito user pool, shown on the "choose your password" screens.
 *
 * Keep in step with `terraform/modules/auth/main.tf` (password_policy) and its test in
 * `terraform/modules/auth/tests/auth.tftest.hcl`. `policy.test.ts` pins these values. The server is the
 * final judge: if Cognito still says no, the screen shows the "doesn't meet the rules" message.
 */
export const PASSWORD_POLICY = {
  minimumLength: 14,
  requireLowercase: true,
  requireUppercase: true,
  requireNumbers: true,
  requireSymbols: true,
  temporaryPasswordValidityDays: 3,
} as const;

/** The symbols Cognito counts: its documented list is all 32 ASCII punctuation marks. A space counts only inside the password. */
const SYMBOLS = new Set('^$*.[]{}()?"!@#%&/\\,><\':;|_~`=+-'.split(''));

export interface PasswordRule {
  key: 'length' | 'lower' | 'upper' | 'number' | 'symbol';
  label: string;
  met: (pw: string) => boolean;
}

export const PASSWORD_RULES: PasswordRule[] = [
  { key: 'length', label: `At least ${PASSWORD_POLICY.minimumLength} characters`, met: (pw) => [...pw].length >= PASSWORD_POLICY.minimumLength },
  { key: 'lower', label: 'A lowercase letter', met: (pw) => /[a-z]/.test(pw) },
  { key: 'upper', label: 'A capital letter', met: (pw) => /[A-Z]/.test(pw) },
  { key: 'number', label: 'A number', met: (pw) => /[0-9]/.test(pw) },
  {
    key: 'symbol',
    label: 'A symbol, like ! or #',
    met: (pw) => [...pw].some((c, i, all) => SYMBOLS.has(c) || (c === ' ' && i > 0 && i < all.length - 1)),
  },
];

export function rulesMet(pw: string): number {
  return PASSWORD_RULES.filter((r) => r.met(pw)).length;
}

export function passwordOk(pw: string): boolean {
  return rulesMet(pw) === PASSWORD_RULES.length && pw === pw.trim();
}

/** For iOS and Safari strong password suggestions, so the suggested password passes. */
export const PASSWORD_RULES_ATTR = `minlength: ${PASSWORD_POLICY.minimumLength}; required: lower; required: upper; required: digit; required: special;`;
