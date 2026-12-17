import Decimal from 'decimal.js';
import type { DecimalInterval, EvidenceVerdict, Recommendation } from '../api/types';
import { formatOdds, formatPercent, parseDecimal } from './format';

/**
 * How many finished bets we need before a percentage means anything.
 * Mirrors MIN_SETTLED_SAMPLE in backend/src/betai/core/evidence.py (the one place the backend keeps its
 * sample thresholds), which sets `sampleSizeWarning` on the Results page. The Overview has no such
 * field, so it uses the same number.
 */
export const MIN_FINISHED_BETS = 30;

export type VerdictCode = EvidenceVerdict['code'];
export type VerdictTone = 'positive' | 'negative' | 'warning' | 'neutral';

/** The verdict in plain words. Never says profit is certain. */
export const VERDICT_TEXT: Record<VerdictCode, { label: string; tone: VerdictTone }> = {
  TOO_EARLY: { label: 'Too early to tell', tone: 'neutral' },
  EDGE_LIKELY: { label: 'Signs of an edge', tone: 'positive' },
  WEAK_POSITIVE: { label: 'Small lead, not clear yet', tone: 'warning' },
  NO_EDGE: { label: 'No clear edge', tone: 'warning' },
  NEGATIVE: { label: 'Worse than the market', tone: 'negative' },
};

/** A count rounded to two significant digits for "about": 2496 -> 2,500, 4836 -> 4,800, 87 -> 87. */
export function aboutCount(n: number): number {
  if (!Number.isFinite(n) || n < 100) return Math.max(0, Math.round(n));
  const step = 10 ** (Math.floor(Math.log10(n)) - 1);
  return Math.round(n / step) * step;
}

/** "312 of about 2,500 needed". Null bets needed (no finished bets yet) says so. */
export function betsNeededText(settled: number, betsNeeded: number | null): string {
  if (betsNeeded === null) return settled === 0 ? 'No finished bets yet' : `${settled.toLocaleString('en-GB')} finished`;
  return `${settled.toLocaleString('en-GB')} of about ${aboutCount(betsNeeded).toLocaleString('en-GB')} needed`;
}

/** 0 to 100 for the progress bar, from the decimal string "0.1248". Display only, never used in money math. */
export function progressPercent(progress: string | null): number {
  const d = progress === null ? null : parseDecimal(progress);
  return d ? Decimal.max(0, Decimal.min(100, d.times(100))).toNumber() : 0;
}

/** "likely +0.5% to +3.6%" for a 95% range. */
export function rangeText(interval: DecimalInterval | null): string | null {
  if (interval === null) return null;
  return `likely ${formatPercent(interval.lower, { signed: true })} to ${formatPercent(interval.upper, { signed: true })}`;
}

/** A signed percent with its range: "+2.1% (likely +0.5% to +3.6%)". */
export function withRange(value: string | null, interval: DecimalInterval | null): string {
  if (value === null) return 'Not available';
  const range = rangeText(interval);
  const v = formatPercent(value, { signed: true });
  return range ? `${v} (${range})` : v;
}

/** What "beats the margin" says, from `beatsMargin`. */
export function marginText(beatsMargin: boolean | null): string {
  if (beatsMargin === null) return 'Not known yet';
  return beatsMargin ? 'Beats the margin' : 'Does not beat the margin';
}

/** Where "bets needed" came from, in one plain sentence. */
/**
 * The ruler's caption in one sentence: "About 7,700 finished bets are needed before profit can show
 * skill rather than luck (assuming a 4.0% edge at average odds of 3.99)."
 */
export function betsNeededBasisText(
  betsNeeded: number | null,
  basis: 'MEASURED_CLV' | 'PLANNING_EDGE' | null,
  edge: string | null,
  avgOdds: string | null,
): string | null {
  if (betsNeeded === null || basis === null || edge === null) return null;
  const odds = avgOdds === null ? '' : ` at average odds of ${formatOdds(avgOdds)}`;
  const e = formatPercent(edge);
  const assumption = basis === 'MEASURED_CLV' ? `your measured price lead of ${e}${odds}` : `a ${e} edge${odds}`;
  return `About ${aboutCount(betsNeeded).toLocaleString('en-GB')} finished bets are needed before profit can show skill rather than luck (assuming ${assumption}).`;
}

export interface RoiText {
  value: string;
  hint: string;
  early: boolean;
}

/** What the Overview ROI tile says. Below the threshold it shows no percentage at all. */
export function overviewRoiText(settledBets: number, roiPercent: string | null, format: (roi: string) => string): RoiText {
  if (settledBets < MIN_FINISHED_BETS || roiPercent === null) {
    return {
      value: 'Too early to tell',
      hint: settledBets === 0 ? 'No finished bets yet' : `Only ${settledBets} finished`,
      early: true,
    };
  }
  return { value: format(roiPercent), hint: 'On finished bets', early: false };
}

/**
 * Picks you skipped (REJECTED) or that ran out of time (EXPIRED), per strategy key.
 * Picks that are still waiting, accepted or withdrawn are not "not taken".
 */
export function notTakenByStrategy(recs: Pick<Recommendation, 'status' | 'strategies'>[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of recs) {
    if (r.status !== 'REJECTED' && r.status !== 'EXPIRED') continue;
    for (const s of r.strategies) out.set(s.key, (out.get(s.key) ?? 0) + 1);
  }
  return out;
}
