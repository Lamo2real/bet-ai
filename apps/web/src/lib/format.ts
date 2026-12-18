/**
 * Formatting helpers. Every number the user sees goes through here so the
 * wording is the same on every screen. Money, odds and probabilities arrive as
 * decimal strings and are handled with decimal.js (never JS floats).
 */
import Decimal from 'decimal.js';

export const DEFAULT_TIME_ZONE = 'Europe/Stockholm';
const LOCALE = 'en-GB';

type DecimalInput = string | number | Decimal;

/** A finite Decimal, or null for anything that is not a number (never throws). */
export function parseDecimal(v: DecimalInput): Decimal | null {
  try {
    const d = new Decimal(v);
    return d.isFinite() ? d : null;
  } catch {
    return null;
  }
}

/** "1234567.5" -> "1,234,567.50" (fixed decimals, grouped). */
function groupFixed(d: Decimal, dp: number): string {
  const fixed = d.abs().toFixed(dp, Decimal.ROUND_HALF_UP);
  const [int = '0', frac] = fixed.split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac !== undefined ? `${grouped}.${frac}` : grouped;
}

function parseIso(iso: string | Date): Date | null {
  const d = iso instanceof Date ? iso : new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** A calendar date ("2026-12-16") as "16 December 2026". The date has no time, so no zone shifts it. */
export function formatDate(isoDate: string): string {
  const d = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d);
}

/** "2 h 15 min", "45 min", "3 days". Input in milliseconds, sign ignored. */
export function formatDuration(ms: number): string {
  const totalMin = Math.round(Math.abs(ms) / 60000);
  if (totalMin < 1) return 'less than a minute';
  if (totalMin < 60) return `${totalMin} min`;
  const days = Math.floor(totalMin / 1440);
  if (days >= 2) return `${days} days`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins === 0 ? `${hours} h` : `${hours} h ${mins} min`;
}

/** Relative wording for a future or past moment: "in 2 h 15 min" or "20 min ago". */
export function formatRelative(target: string | Date, now: Date = new Date()): string {
  const t = parseIso(target);
  if (!t) return 'unknown time';
  const diff = t.getTime() - now.getTime();
  if (Math.abs(diff) < 60000) return 'now';
  return diff > 0 ? `in ${formatDuration(diff)}` : `${formatDuration(diff)} ago`;
}

export interface TimeLeft {
  /** "Open for 2 h 15 min", "Closes in under a minute", "Ran out of time" or "Closing time not known". */
  text: string;
  /** True once the moment has passed. */
  expired: boolean;
}

/** How long a pick stays open, in words that read right at every point, including after the end. */
export function formatTimeLeft(target: string | Date, now: Date = new Date()): TimeLeft {
  const t = parseIso(target);
  if (!t) return { text: 'Closing time not known', expired: false };
  const diff = t.getTime() - now.getTime();
  if (diff <= 0) return { text: 'Ran out of time', expired: true };
  if (diff < 60000) return { text: 'Closes in under a minute', expired: false };
  return { text: `Open for ${formatDuration(diff)}`, expired: false };
}

export interface KickoffText {
  /** "Sat 30 Nov, 15:00" in the user's time zone. */
  absolute: string;
  /** "in 2 h 15 min", "started 20 min ago", "now". */
  relative: string;
  /** Both together: "Sat 30 Nov, 15:00 (in 2 h 15 min)". */
  label: string;
  /** True when kick-off is in the past. */
  started: boolean;
}

export function formatKickoff(isoUtc: string, timeZone: string = DEFAULT_TIME_ZONE, now: Date = new Date()): KickoffText {
  const t = parseIso(isoUtc);
  if (!t) return { absolute: 'Unknown time', relative: 'unknown', label: 'Unknown time', started: false };
  let absolute: string;
  try {
    const parts = new Intl.DateTimeFormat(LOCALE, {
      timeZone,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(t);
    const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
    absolute = `${get('weekday')} ${get('day')} ${get('month')}, ${get('hour')}:${get('minute')}`;
  } catch {
    absolute = t.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  }
  const diff = t.getTime() - now.getTime();
  const started = diff < 0;
  let relative: string;
  if (Math.abs(diff) < 60000) relative = 'now';
  else if (started) relative = `started ${formatDuration(diff)} ago`;
  else relative = `in ${formatDuration(diff)}`;
  return { absolute, relative, label: `${absolute} (${relative})`, started };
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function timeAgo(iso: string | Date | null | undefined, now: Date = new Date()): string {
  if (!iso) return 'never';
  const t = parseIso(iso);
  if (!t) return 'unknown';
  const diff = now.getTime() - t.getTime();
  if (diff < 0) return formatRelative(t, now);
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? '1 day ago' : `${d} days ago`;
}

export interface MoneyLike {
  amount: string;
  currency: string;
}

/**
 * "EUR 1,234.50". Uses the currency code (works for crypto like USDT too).
 * `signed` adds "+" to positive values (for profit and loss).
 */
export function formatMoney(
  money: MoneyLike | null | undefined,
  options: { signed?: boolean; dp?: number } = {},
): string {
  if (!money) return 'Not available';
  const d = parseDecimal(money.amount);
  if (!d) return 'Not available';
  const dp = options.dp ?? 2;
  const body = `${money.currency} ${groupFixed(d, dp)}`;
  if (d.isNegative() && !d.isZero()) return `-${body}`;
  if (options.signed && d.greaterThan(0)) return `+${body}`;
  return body;
}

/** Decimal odds with 2 decimals: "5" -> "5.00". */
export function formatOdds(odds: DecimalInput | null | undefined): string {
  if (odds === null || odds === undefined) return 'Not available';
  const d = parseDecimal(odds);
  return d ? d.toFixed(2, Decimal.ROUND_HALF_UP) : 'Not available';
}

/** Fraction to percent: "0.052" -> "5.2%". `signed` gives "+5.2%". */
export function formatPercent(
  fraction: DecimalInput | null | undefined,
  options: { dp?: number; signed?: boolean } = {},
): string {
  if (fraction === null || fraction === undefined) return 'Not available';
  const d = parseDecimal(fraction);
  if (!d) return 'Not available';
  const pct = d.times(100);
  const dp = options.dp ?? 1;
  const text = `${groupFixed(pct, dp)}%`;
  const rounded = new Decimal(pct.toFixed(dp, Decimal.ROUND_HALF_UP));
  if (rounded.isNegative() && !rounded.isZero()) return `-${text}`;
  if (options.signed && rounded.greaterThan(0)) return `+${text}`;
  return text;
}

/**
 * Probability in plain words: "0.28" -> "28%, about 1 in 4".
 * From 35% to 65% it uses tenths ("40%, about 4 in 10") because "1 in 2" reads as a coin flip.
 * Below 35% it uses the clearest "1 in N", above 65% "N in 10". The picture never differs from the
 * real chance by more than 5 percentage points.
 */
export function formatProbabilityPlain(p: DecimalInput | null | undefined): string {
  if (p === null || p === undefined) return 'Not available';
  const d = parseDecimal(p);
  if (!d || d.isNegative() || d.greaterThan(1)) return 'Not available';
  if (d.isZero()) return '0%, practically never';
  if (d.equals(1)) return '100%, certain';
  const pct = d.times(100);
  if (pct.lessThan(1)) {
    const n = new Decimal(1).dividedBy(d).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
    return `less than 1%, about 1 in ${groupFixed(n, 0)}`;
  }
  const pctText = `${pct.toFixed(0, Decimal.ROUND_HALF_UP)}%`;
  const tenths = d.times(10).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  const inTenths = () =>
    tenths.greaterThanOrEqualTo(10) ? `${pctText}, almost certain` : `${pctText}, about ${tenths.toFixed(0)} in 10`;
  if (d.lessThan(0.35)) {
    const n = new Decimal(1).dividedBy(d).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
    const off = new Decimal(1).dividedBy(n).minus(d).abs();
    // "1 in N" is the clearest picture while it stays close to the real chance.
    if (off.lessThanOrEqualTo(0.05)) return `${pctText}, about 1 in ${n.toFixed(0)}`;
  }
  return inTenths();
}

/**
 * Expected value in plain words: "0.4000" -> "+40% expected return per 1 EUR, an estimate".
 */
export function formatEv(ev: DecimalInput | null | undefined, currency = 'EUR'): string {
  if (ev === null || ev === undefined) return 'Not available';
  const pct = formatPercent(ev, { dp: 0, signed: true });
  if (pct === 'Not available') return pct;
  return `${pct} expected return per 1 ${currency}, an estimate`;
}
