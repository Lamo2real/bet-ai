import Decimal from 'decimal.js';
import type { Settings } from '../../../api/types';
import { formatMoney, parseDecimal } from '../../../lib/format';
import type { OrchardId } from './types';

/** Area names, defined once: the settings screens, the top bar, the palette, Help and What's new use them. */
export const ORCHARD_TITLE = {
  money: 'Money and safety',
  picks: 'Picks and strategy',
  alerts: 'Accounts and alerts',
  appearance: 'Look and feel',
} as const satisfies Record<OrchardId, string>;

/** One separator for every place a setting is named by its path. */
export const SETTINGS_PATH_SEPARATOR = ' > ';

/** "Settings > Money and safety > Stop betting". */
export function settingsPath(...parts: string[]): string {
  return ['Settings', ...parts].join(SETTINGS_PATH_SEPARATOR);
}

export const money = (s: Settings, amount: string) => formatMoney({ amount, currency: s.money.currency });

/** "0.05" -> "5%", "0.025" -> "2.5%". */
export function fractionToPercentText(v: string): string {
  const d = parseDecimal(v);
  if (!d) return v;
  return `${d.times(100).toDecimalPlaces(2).toString()}%`;
}

/** Slider position for a stored fraction: "0.05" -> 5. */
export function fractionToSlider(v: string): number {
  const d = parseDecimal(v);
  return d ? d.times(100).toNumber() : 0;
}

/** Stored fraction for a slider position: 5 -> "0.05", 2.5 -> "0.025". */
export function sliderToFraction(n: number): string {
  return new Decimal(String(n)).dividedBy(100).toString();
}

/** "8.47" in steps of "5.00" -> "EUR 5.00". Rounds DOWN, like the server. */
export function roundDownText(s: Settings, amount: string, step: string): string {
  const a = parseDecimal(amount);
  const st = parseDecimal(step);
  if (!a || !st || st.lte(0)) return money(s, amount);
  return money(s, a.dividedBy(st).floor().times(st).toFixed(2, Decimal.ROUND_DOWN));
}

/** Plain check for a typed decimal between min and max (inclusive). */
export function validateDecimalRange(value: string, min: string, max: string, example: string): string | null {
  if (value.trim() === '') return `Type a number, for example ${example}.`;
  const d = parseDecimal(value);
  if (!d) return `That is not a number. Use digits and a dot, for example ${example}.`;
  if (d.lt(min)) return `The smallest you can choose is ${min}.`;
  if (d.gt(max)) return `The biggest you can choose is ${max}.`;
  return null;
}

/** "1.50" -> "1.5". */
export function plainNumber(v: string): string {
  const d = parseDecimal(v);
  return d ? d.toString() : v;
}

/** Required edge for the minimum EV times a band multiplier, as percent text. */
export function bandEdgeText(s: Settings, multiplier: string): string {
  const min = parseDecimal(s.picks.minExpectedValue);
  const m = parseDecimal(multiplier);
  if (!min || !m) return fractionToPercentText(s.picks.minExpectedValue);
  return fractionToPercentText(min.gt(0) ? min.times(m).toString() : min.toString());
}

export function validateMoney(value: string): string | null {
  if (value.trim() === '') return 'Type an amount, for example 10.00.';
  const d = parseDecimal(value);
  if (!d) return 'That is not a number. Use digits and a dot, for example 10.00.';
  if (d.lte(0)) return 'The amount must be more than 0.';
  if (d.gt(1_000_000)) return 'That is more than we allow. Pick an amount under 1,000,000.';
  return null;
}

export function validateWhole(min: number, max: number) {
  return (value: number): string | null => {
    if (!Number.isFinite(value)) return 'Type a whole number.';
    if (!Number.isInteger(value)) return 'Use a whole number, no decimals.';
    if (value < min) return `The smallest you can choose is ${min}.`;
    if (value > max) return `The biggest you can choose is ${max}.`;
    return null;
  };
}

export function kellyWords(v: string): string {
  const d = parseDecimal(v);
  if (!d) return v;
  if (d.eq('0.25')) return 'a quarter';
  if (d.eq('0.5')) return 'half';
  if (d.eq('1')) return 'the full amount';
  if (d.eq('0.1')) return 'a tenth';
  return `${d.times(100).toDecimalPlaces(0).toString()}%`;
}

export const list = (items: string[], max = 3) =>
  items.length <= max ? items.join(', ') : `${items.slice(0, max).join(', ')} and ${items.length - max} more`;

export function timeIn(tz: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(new Date());
  } catch {
    return '';
  }
}

export function timeZoneCity(tz: string): string {
  const last = tz.split('/').pop() ?? tz;
  return last.replace(/_/g, ' ');
}
