import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PASSWORD_POLICY, PASSWORD_RULES, passwordOk, rulesMet } from './policy';

describe('password policy', () => {
  it('matches the user pool password_policy in Terraform', () => {
    const tf = readFileSync(resolve(__dirname, '../../../../../terraform/modules/auth/main.tf'), 'utf8');
    const block = tf.slice(tf.indexOf('password_policy {'), tf.indexOf('}', tf.indexOf('password_policy {')));
    const val = (k: string) => new RegExp(`${k}\\s*=\\s*(\\S+)`).exec(block)?.[1];
    expect(Number(val('minimum_length'))).toBe(PASSWORD_POLICY.minimumLength);
    expect(val('require_lowercase')).toBe(String(PASSWORD_POLICY.requireLowercase));
    expect(val('require_uppercase')).toBe(String(PASSWORD_POLICY.requireUppercase));
    expect(val('require_numbers')).toBe(String(PASSWORD_POLICY.requireNumbers));
    expect(val('require_symbols')).toBe(String(PASSWORD_POLICY.requireSymbols));
    expect(Number(val('temporary_password_validity_days'))).toBe(PASSWORD_POLICY.temporaryPasswordValidityDays);
  });

  it('checks each rule', () => {
    expect(PASSWORD_RULES.map((r) => r.label)).toEqual([
      'At least 14 characters',
      'A lowercase letter',
      'A capital letter',
      'A number',
      'A symbol, like ! or #',
    ]);
    expect(rulesMet('')).toBe(0);
    expect(rulesMet('abc')).toBe(1);
    expect(passwordOk('Reading-desk-42')).toBe(true);
    expect(passwordOk('reading desk 42X')).toBe(true);
    expect(passwordOk('Readingdesk4200')).toBe(false);
    expect(passwordOk(' Reading-desk-42')).toBe(false);
    expect(passwordOk('Short-1a')).toBe(false);
  });
});
