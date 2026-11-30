import type { Recommendation } from '../api/types';

/**
 * How many finished bets we need before a percentage means anything.
 * Mirrors MIN_SETTLED_SAMPLE in backend/src/betai/services/performance.py, which sets
 * `sampleSizeWarning` on the Performance page. The Overview has no such field, so it uses the same number.
 */
export const MIN_FINISHED_BETS = 30;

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
