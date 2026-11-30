/**
 * "Are you sure?" check for risky settings.
 *
 * The rules come from the server (GET /v1/meta, `safeLimitRules`), written as data. The backend
 * test suite proves each rule gives the same answer and the same message as the Python rule it
 * describes, so the thresholds live in one place only.
 */
import Decimal from 'decimal.js';
import type { SafeLimitRule, Settings } from '../api/types';

export interface SettingsWarning {
  path: string;
  message: string;
}

function valueAt(settings: Settings, path: string): unknown {
  let acc: unknown = settings;
  for (const key of path.split('.')) {
    acc = typeof acc === 'object' && acc !== null ? (acc as Record<string, unknown>)[key] : undefined;
  }
  return acc;
}

function text(v: unknown): string {
  return typeof v === 'boolean' ? String(v) : String(v ?? '');
}

/** True when `settings` is in the risky state the rule describes. */
export function isRisky(rule: SafeLimitRule, settings: Settings): boolean {
  if (rule.onlyWhen && text(valueAt(settings, rule.onlyWhen.path)) !== rule.onlyWhen.equals) return false;
  const value = valueAt(settings, rule.path);
  if (value === undefined || value === null) return false;
  if (rule.kind === 'equals') return text(value) === rule.threshold;
  try {
    const n = new Decimal(text(value));
    return rule.kind === 'greaterThan' ? n.gt(rule.threshold) : n.lt(rule.threshold);
  } catch {
    return false;
  }
}

function render(rule: SafeLimitRule, settings: Settings): string {
  return rule.message
    .replaceAll('{value}', text(valueAt(settings, rule.path)))
    .replaceAll('{currency}', settings.money.currency);
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Warnings that changing `current` into `next` newly triggers: only values that changed and
 * became risky. Without `current`, every risky value except the STOP BETTING switch.
 */
export function settingsWarnings(rules: readonly SafeLimitRule[], next: Settings, current?: Settings): SettingsWarning[] {
  const out: SettingsWarning[] = [];
  for (const rule of rules) {
    if (!isRisky(rule, next)) continue;
    if (!current) {
      if (rule.path === 'money.globalStop') continue;
    } else if (same(valueAt(next, rule.path), valueAt(current, rule.path)) || isRisky(rule, current)) {
      continue;
    }
    out.push({ path: rule.path, message: render(rule, next) });
  }
  return out;
}
