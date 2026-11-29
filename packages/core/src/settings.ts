/**
 * Safe default settings, deep merge for PATCH /v1/settings, section reset,
 * and the thresholds at which the UI must ask "are you sure?".
 */
import { dec } from './decimal.js';
import { MarketType, Settings } from './schemas.js';
import { defaultStrategyToggles } from './strategies/registry.js';

export type SettingsSection = 'money' | 'picks' | 'alerts' | 'appearance';
export const SETTINGS_SECTIONS: readonly SettingsSection[] = ['money', 'picks', 'alerts', 'appearance'];

/**
 * Safe defaults. Notes on units:
 * - `percentOfBankroll` is a PERCENTAGE: "1.00" means 1% of the bankroll.
 * - `kellyFraction` is a FRACTION: "0.25" means a quarter of the Kelly stake.
 * - `minExpectedValue` and `maxOddsMovement` are FRACTIONS: "0.05" = 5%.
 */
export function defaultSettings(): Settings {
  return Settings.parse({
    money: {
      mode: 'PAPER',
      currency: 'EUR',
      stake: { method: 'FIXED', fixedAmount: '5.00', percentOfBankroll: '1.00', kellyFraction: '0.25' },
      limits: { maxStakePerBet: '10.00', maxOpenExposure: '50.00', maxDailyLoss: '25.00', maxBetsPerDay: 5 },
      globalStop: false,
    },
    picks: {
      minConfidence: 60,
      minExpectedValue: '0.05',
      maxOddsMovement: '0.03',
      maxRecommendationAgeMinutes: 30,
      competitions: [],
      markets: [...MarketType.options],
      bookmakers: [],
      strategies: defaultStrategyToggles(),
    },
    alerts: {
      inApp: true,
      minConfidenceToNotify: 60,
      channels: {
        email: { enabled: false, address: null },
        push: { enabled: false },
        telegram: { enabled: false, chatId: null },
      },
      triggers: {
        newRecommendation: true,
        lineupChange: true,
        oddsMoved: true,
        marketSuspended: true,
        betResult: true,
        feedFailure: true,
        riskLimit: true,
      },
    },
    appearance: {
      background: 'STRIPES',
      backgroundDim: 30,
      glass: 'FULL',
      timeZone: 'Europe/Stockholm',
      textScale: 100,
      motion: 'SYSTEM',
      oddsFormat: 'DECIMAL',
    },
  });
}

export const DEFAULT_SETTINGS: Readonly<Settings> = deepFreeze(defaultSettings());

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Deep merge: objects merge key by key, arrays and primitives replace. */
function deepMerge(base: unknown, patch: unknown): unknown {
  if (!isPlainObject(patch) || !isPlainObject(base)) return structuredClone(patch);
  const out: Record<string, unknown> = { ...structuredClone(base) };
  for (const [k, v] of Object.entries(patch)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    out[k] = k in out ? deepMerge(out[k], v) : structuredClone(v);
  }
  return out;
}

/**
 * Apply a partial update and validate the whole result.
 * Throws a ZodError if the result is not valid Settings (nothing is half-applied).
 */
export function mergeSettings(current: Settings, patch: unknown): Settings {
  return Settings.parse(deepMerge(current, patch));
}

/**
 * Restore one section to safe defaults. The STOP BETTING switch is never
 * turned off by a reset: if it was on, it stays on.
 */
export function resetSection(current: Settings, section: SettingsSection): Settings {
  const defaults = defaultSettings();
  const next: Settings = { ...structuredClone(current), [section]: defaults[section] };
  if (section === 'money' && current.money.globalStop) next.money.globalStop = true;
  return Settings.parse(next);
}

export interface SafeLimitWarning {
  /** Dotted path of the leaf, e.g. "money.limits.maxStakePerBet". */
  path: string;
  /** Plain description of the threshold, for docs and tooltips. */
  rule: string;
  /** True when the value is risky enough to need a confirmation. */
  isRisky: (s: Settings) => boolean;
  /** Message shown in the confirmation dialog. */
  message: (s: Settings) => string;
}

const gt = (v: string, limit: string): boolean => dec(v).gt(dec(limit));
const lt = (v: string, limit: string): boolean => dec(v).lt(dec(limit));

/** Thresholds where the UI asks for confirmation before saving. */
export const SAFE_LIMIT_WARNINGS: readonly SafeLimitWarning[] = Object.freeze([
  {
    path: 'money.mode',
    rule: 'mode is LIVE',
    isRisky: (s) => s.money.mode === 'LIVE',
    message: () => 'LIVE mode uses real money. Bets you accept will really be placed. Are you sure?',
  },
  {
    path: 'money.limits.maxStakePerBet',
    rule: 'above 50',
    isRisky: (s) => gt(s.money.limits.maxStakePerBet, '50'),
    message: (s) => `Your biggest single bet would be ${s.money.currency} ${s.money.limits.maxStakePerBet}. That is a lot. Are you sure?`,
  },
  {
    path: 'money.limits.maxOpenExposure',
    rule: 'above 250',
    isRisky: (s) => gt(s.money.limits.maxOpenExposure, '250'),
    message: (s) => `Up to ${s.money.currency} ${s.money.limits.maxOpenExposure} could be riding on open bets at once. Are you sure?`,
  },
  {
    path: 'money.limits.maxDailyLoss',
    rule: 'above 100',
    isRisky: (s) => gt(s.money.limits.maxDailyLoss, '100'),
    message: (s) => `You could lose up to ${s.money.currency} ${s.money.limits.maxDailyLoss} in one day. Are you sure?`,
  },
  {
    path: 'money.limits.maxBetsPerDay',
    rule: 'above 20',
    isRisky: (s) => s.money.limits.maxBetsPerDay > 20,
    message: (s) => `${s.money.limits.maxBetsPerDay} bets a day is a lot. Are you sure?`,
  },
  {
    path: 'money.stake.percentOfBankroll',
    rule: 'above 5 (percent)',
    isRisky: (s) => s.money.stake.method === 'PERCENT_OF_BANKROLL' && gt(s.money.stake.percentOfBankroll, '5'),
    message: (s) => `Each bet would use ${s.money.stake.percentOfBankroll}% of your money. A few losses in a row would hurt. Are you sure?`,
  },
  {
    path: 'money.stake.kellyFraction',
    rule: 'above 0.5',
    isRisky: (s) => s.money.stake.method === 'FRACTIONAL_KELLY' && gt(s.money.stake.kellyFraction, '0.5'),
    message: () => 'More than half Kelly makes your bets big and swingy if our estimates are a bit off. Are you sure?',
  },
  {
    path: 'money.globalStop',
    rule: 'switching the STOP BETTING switch off',
    isRisky: (s) => !s.money.globalStop,
    message: () => 'Betting will be allowed again. Are you sure?',
  },
  {
    path: 'picks.minConfidence',
    rule: 'below 40',
    isRisky: (s) => s.picks.minConfidence < 40,
    message: (s) => `You would see tips we only trust ${s.picks.minConfidence} out of 100. Are you sure?`,
  },
  {
    path: 'picks.minExpectedValue',
    rule: 'below 0.02',
    isRisky: (s) => lt(s.picks.minExpectedValue, '0.02'),
    message: () => 'Tips with a tiny edge can easily be wrong. Are you sure?',
  },
  {
    path: 'picks.maxOddsMovement',
    rule: 'above 0.10',
    isRisky: (s) => gt(s.picks.maxOddsMovement, '0.10'),
    message: () => 'Bets would go through even if the odds drop by more than 10%. Are you sure?',
  },
]);

/**
 * Warnings that a change from `current` to `next` newly triggers.
 * Only leaves that changed and became risky are returned.
 */
export function settingsWarnings(next: Settings, current?: Settings): { path: string; message: string }[] {
  return SAFE_LIMIT_WARNINGS.filter((w) => {
    if (!w.isRisky(next)) return false;
    if (!current) return w.path !== 'money.globalStop';
    return getPath(next, w.path) !== getPath(current, w.path) && !w.isRisky(current);
  }).map((w) => ({ path: w.path, message: w.message(next) }));
}

function getPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, k) => (isPlainObject(acc) ? acc[k] : undefined), obj);
}

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === 'object') {
    for (const v of Object.values(obj)) deepFreeze(v);
    Object.freeze(obj);
  }
  return obj;
}
