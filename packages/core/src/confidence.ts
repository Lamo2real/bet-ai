/**
 * AI confidence score (1 to 100).
 *
 * IMPORTANT: confidence is NOT a probability. It does not mean "the bet wins
 * X% of the time". It measures how much we trust the analysis behind an
 * estimate: are the facts confirmed, is the data fresh and complete, has the
 * model proved itself, is the market stable. A bet can have high confidence
 * and still be unlikely to win (for example a well-understood 28 in 100 shot).
 *
 * The score is a weighted sum of ten documented factors (`ConfidenceFactorKey`).
 * Weights are fixed in `CONFIDENCE_WEIGHTS` and sum to exactly 1. Each factor is
 * scored 0 to 100 by a simple, documented rule below. The full method is in
 * docs/STRATEGY_SKILLS.md, section "Confidence methodology".
 *
 * Before scoring, hard gates check critical inputs. If any gate fails the
 * result is `{ insufficient: true, reasons }` and no recommendation may be made.
 */
import type { Certainty, ConfidenceFactor, ConfidenceFactorKey } from './schemas.js';

export type LineupStatus = 'CONFIRMED' | 'EXPECTED' | 'UNKNOWN';

export interface ConfidenceInputs {
  /** Is the player's place in the lineup officially confirmed? */
  lineupStatus: LineupStatus;
  /** How sure we are about the player's actual role in this match. */
  roleCertainty: Certainty | 'UNKNOWN';
  /** Is there a current price for the selection at all? */
  oddsAvailable: boolean;
  /** Age of the price, in minutes. null when unknown. */
  oddsAgeMinutes: number | null;
  /** Age of the lineup or role information, in minutes. null when there is none. */
  lineupAgeMinutes: number | null;
  /** Age of the player statistics, in minutes. null when there are none. */
  statsAgeMinutes: number | null;
  /** Share of required statistics fields that are present, 0 to 1. */
  statsCompleteness: number;
  /** How sure we are about expected minutes, 0 to 1. */
  minutesCertainty: number;
  /** Number of relevant past matches behind the estimate. */
  sampleSize: number;
  /** Out-of-sample Brier score of the model, or null if not validated yet. */
  modelBrier: number | null;
  /** Brier score of a simple baseline on the same data (for example the market). */
  baselineBrier: number | null;
  /** Largest relative odds movement in the recent window, e.g. 0.05 = 5%. */
  marketMovement: number;
  /** Spread between independent model probabilities (max minus min), or null if only one model. */
  modelSpread: number | null;
  /** Relative change of the probability when key assumptions are nudged, e.g. 0.2 = 20%. */
  sensitivity: number;
}

export interface ConfidenceThresholds {
  /** Older prices than this are stale: hard gate. */
  maxOddsAgeMinutes: number;
  /** Lineup information older than this scores 50 on freshness, twice as old scores 0. */
  maxLineupAgeMinutes: number;
  /** Statistics older than this score 50 on freshness, twice as old scores 0. */
  maxStatsAgeMinutes: number;
  /** Fewer relevant matches than this: hard gate. */
  minSampleSize: number;
  /** Sample size that earns a full SAMPLE_SIZE score. */
  targetSampleSize: number;
}

export const DEFAULT_CONFIDENCE_THRESHOLDS: Readonly<ConfidenceThresholds> = Object.freeze({
  maxOddsAgeMinutes: 10,
  maxLineupAgeMinutes: 90,
  maxStatsAgeMinutes: 7 * 24 * 60,
  minSampleSize: 5,
  targetSampleSize: 30,
});

/**
 * Default factor weights. They sum to exactly 1 (checked by tests).
 * Lineup and role carry the most weight because the whole product is about
 * knowing who plays where.
 */
export const CONFIDENCE_WEIGHTS: Readonly<Record<ConfidenceFactorKey, number>> = Object.freeze({
  LINEUP_STATUS: 0.15,
  ROLE_CERTAINTY: 0.15,
  DATA_FRESHNESS: 0.1,
  STATS_QUALITY: 0.1,
  MINUTES_CERTAINTY: 0.1,
  SAMPLE_SIZE: 0.1,
  MODEL_CALIBRATION: 0.1,
  MARKET_STABILITY: 0.08,
  MODEL_AGREEMENT: 0.06,
  ASSUMPTION_SENSITIVITY: 0.06,
});

/** Plain names for the UI. */
export const CONFIDENCE_FACTOR_LABELS: Readonly<Record<ConfidenceFactorKey, string>> = Object.freeze({
  LINEUP_STATUS: 'Is the lineup confirmed?',
  ROLE_CERTAINTY: 'Do we know where the player will play?',
  DATA_FRESHNESS: 'Is the data fresh?',
  STATS_QUALITY: 'Are the player stats complete?',
  MINUTES_CERTAINTY: 'Do we know how long the player will play?',
  SAMPLE_SIZE: 'Do we have enough past matches?',
  MODEL_CALIBRATION: 'Has the model been right before?',
  MARKET_STABILITY: 'Are the odds steady?',
  MODEL_AGREEMENT: 'Do different models agree?',
  ASSUMPTION_SENSITIVITY: 'Does the answer hold if our guesses are a bit off?',
});

export type ConfidenceResult =
  | { insufficient: false; score: number; factors: ConfidenceFactor[] }
  | { insufficient: true; reasons: string[] };

const clamp = (x: number, lo = 0, hi = 100): number => Math.min(hi, Math.max(lo, x));
const toInt = (x: number): number => Math.round(clamp(x));

/** Freshness of one source: 100 when brand new, 50 at the threshold, 0 at twice the threshold. */
function freshnessScore(ageMinutes: number, threshold: number): number {
  if (threshold <= 0) return 0;
  return clamp(100 * (1 - Math.max(0, ageMinutes) / (2 * threshold)));
}

/** Hard gates. Returns plain reasons; empty list means all gates passed. */
export function confidenceGates(
  inputs: ConfidenceInputs,
  thresholds: ConfidenceThresholds = DEFAULT_CONFIDENCE_THRESHOLDS,
): string[] {
  const reasons: string[] = [];
  if (!inputs.oddsAvailable) {
    reasons.push('There is no price for this bet right now.');
  } else if (inputs.oddsAgeMinutes === null || inputs.oddsAgeMinutes > thresholds.maxOddsAgeMinutes) {
    reasons.push(
      `The price is too old to trust (older than ${thresholds.maxOddsAgeMinutes} minutes or of unknown age).`,
    );
  }
  if (inputs.lineupStatus === 'UNKNOWN' && inputs.roleCertainty === 'UNKNOWN') {
    reasons.push('We do not know if the player starts or where he will play.');
  }
  if (inputs.sampleSize < thresholds.minSampleSize) {
    reasons.push(
      `Not enough past matches to judge this player (${inputs.sampleSize}, we need at least ${thresholds.minSampleSize}).`,
    );
  }
  return reasons;
}

/**
 * Compute the confidence score. Remember: this is NOT a probability.
 */
export function computeConfidence(
  inputs: ConfidenceInputs,
  thresholds: ConfidenceThresholds = DEFAULT_CONFIDENCE_THRESHOLDS,
): ConfidenceResult {
  const reasons = confidenceGates(inputs, thresholds);
  if (reasons.length > 0) return { insufficient: true, reasons };

  const scores: Record<ConfidenceFactorKey, { score: number; note: string }> = {
    LINEUP_STATUS: lineupFactor(inputs.lineupStatus),
    ROLE_CERTAINTY: roleFactor(inputs.roleCertainty),
    DATA_FRESHNESS: freshnessFactor(inputs, thresholds),
    STATS_QUALITY: {
      score: toInt(inputs.statsCompleteness * 100),
      note: `${toInt(inputs.statsCompleteness * 100)} out of 100 of the needed stats are present.`,
    },
    MINUTES_CERTAINTY: {
      score: toInt(inputs.minutesCertainty * 100),
      note:
        inputs.minutesCertainty >= 0.8
          ? 'We are fairly sure how long the player will play.'
          : 'We are not sure how long the player will play.',
    },
    SAMPLE_SIZE: {
      // Square root: the first matches teach us the most.
      score: toInt(100 * Math.sqrt(Math.max(0, inputs.sampleSize) / thresholds.targetSampleSize)),
      note: `${inputs.sampleSize} relevant past matches (full marks from ${thresholds.targetSampleSize}).`,
    },
    MODEL_CALIBRATION: calibrationFactor(inputs.modelBrier, inputs.baselineBrier),
    MARKET_STABILITY: {
      // 0% movement = 100, 5% = 50, 10% or more = 0.
      score: toInt(100 - Math.abs(inputs.marketMovement) * 1000),
      note: `The odds moved up to ${(Math.abs(inputs.marketMovement) * 100).toFixed(1)}% recently.`,
    },
    MODEL_AGREEMENT:
      inputs.modelSpread === null
        ? { score: 50, note: 'Only one model looked at this, so there is nothing to compare with.' }
        : {
            // Spread 0 = 100, 0.10 = 50, 0.20 or more = 0.
            score: toInt(100 - Math.abs(inputs.modelSpread) * 500),
            note: `Models differ by ${(Math.abs(inputs.modelSpread) * 100).toFixed(1)} percentage points.`,
          },
    ASSUMPTION_SENSITIVITY: {
      // 0% change = 100, 25% = 50, 50% or more = 0.
      score: toInt(100 - Math.abs(inputs.sensitivity) * 200),
      note:
        inputs.sensitivity <= 0.15
          ? 'The estimate barely changes if our guesses are a bit off.'
          : 'The estimate changes a lot if our guesses are a bit off.',
    },
  };

  const keys = Object.keys(CONFIDENCE_WEIGHTS) as ConfidenceFactorKey[];
  // Integer arithmetic (weights in hundredths) so the sum is exact.
  let weighted = 0;
  const factors: ConfidenceFactor[] = keys.map((key) => {
    const weight = CONFIDENCE_WEIGHTS[key];
    const { score, note } = scores[key];
    weighted += Math.round(weight * 100) * score;
    return { key, score, weight, note };
  });
  const score = Math.max(1, Math.min(100, Math.round(weighted / 100)));
  return { insufficient: false, score, factors };
}

function lineupFactor(status: LineupStatus): { score: number; note: string } {
  switch (status) {
    case 'CONFIRMED':
      return { score: 100, note: 'The official lineup is out and confirms it.' };
    case 'EXPECTED':
      return { score: 60, note: 'This is the expected lineup, not the official one yet.' };
    default:
      return { score: 10, note: 'We do not know the lineup yet.' };
  }
}

function roleFactor(c: Certainty | 'UNKNOWN'): { score: number; note: string } {
  switch (c) {
    case 'CONFIRMED':
      return { score: 100, note: 'The position is confirmed by the official lineup.' };
    case 'INFERRED':
      return { score: 65, note: 'The position is our best reading of the lineup, not official.' };
    case 'UNCERTAIN':
      return { score: 30, note: 'We are unsure where the player will play.' };
    default:
      return { score: 0, note: 'We do not know where the player will play.' };
  }
}

function freshnessFactor(i: ConfidenceInputs, t: ConfidenceThresholds): { score: number; note: string } {
  const parts: { name: string; score: number }[] = [];
  if (i.oddsAgeMinutes !== null) parts.push({ name: 'price', score: freshnessScore(i.oddsAgeMinutes, t.maxOddsAgeMinutes) });
  if (i.lineupAgeMinutes !== null) parts.push({ name: 'lineup', score: freshnessScore(i.lineupAgeMinutes, t.maxLineupAgeMinutes) });
  if (i.statsAgeMinutes !== null) parts.push({ name: 'stats', score: freshnessScore(i.statsAgeMinutes, t.maxStatsAgeMinutes) });
  if (parts.length === 0) return { score: 0, note: 'We do not know how old the data is.' };
  // The weakest source decides: one stale input is enough to doubt the whole picture.
  const worst = parts.reduce((a, b) => (b.score < a.score ? b : a));
  return {
    score: toInt(worst.score),
    note: worst.score >= 50 ? 'All data is fresh enough.' : `The ${worst.name} data is getting old.`,
  };
}

function calibrationFactor(model: number | null, baseline: number | null): { score: number; note: string } {
  if (model === null || baseline === null || baseline <= 0) {
    return { score: 40, note: 'The model has not been tested on enough past results yet.' };
  }
  // Brier skill: 0 = as good as the baseline, 0.2 = 20% better. 50 + skill * 250.
  const skill = 1 - model / baseline;
  return {
    score: toInt(50 + skill * 250),
    note:
      skill > 0
        ? `In past tests the model beat a simple baseline by ${(skill * 100).toFixed(1)}%.`
        : 'In past tests the model did not beat a simple baseline.',
  };
}
