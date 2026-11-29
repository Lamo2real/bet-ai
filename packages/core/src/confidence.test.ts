import { describe, expect, it } from 'vitest';
import { CONFIDENCE_WEIGHTS, type ConfidenceInputs, computeConfidence } from './confidence.js';
import { ConfidenceFactor } from './schemas.js';
import { D } from './decimal.js';

const strong: ConfidenceInputs = {
  lineupStatus: 'CONFIRMED',
  roleCertainty: 'CONFIRMED',
  oddsAvailable: true,
  oddsAgeMinutes: 1,
  lineupAgeMinutes: 10,
  statsAgeMinutes: 600,
  statsCompleteness: 1,
  minutesCertainty: 0.9,
  sampleSize: 40,
  modelBrier: 0.18,
  baselineBrier: 0.2,
  marketMovement: 0.01,
  modelSpread: 0.02,
  sensitivity: 0.1,
};

describe('computeConfidence', () => {
  it('has ten weights that sum to exactly 1', () => {
    const sum = Object.values(CONFIDENCE_WEIGHTS).reduce((a, w) => a.plus(w), new D(0));
    expect(sum.eq(1)).toBe(true);
    expect(Object.keys(CONFIDENCE_WEIGHTS)).toHaveLength(10);
  });

  it('strong inputs give a high score with ten valid factors', () => {
    const r = computeConfidence(strong);
    expect(r.insufficient).toBe(false);
    if (r.insufficient) return;
    expect(r.score).toBeGreaterThanOrEqual(85);
    expect(r.score).toBeLessThanOrEqual(100);
    expect(r.factors).toHaveLength(10);
    for (const f of r.factors) expect(() => ConfidenceFactor.parse(f)).not.toThrow();
  });

  it('weaker evidence lowers the score', () => {
    const strongR = computeConfidence(strong);
    const weakR = computeConfidence({
      ...strong,
      lineupStatus: 'EXPECTED',
      roleCertainty: 'UNCERTAIN',
      minutesCertainty: 0.4,
      modelBrier: null,
    });
    if (strongR.insufficient || weakR.insufficient) throw new Error('unexpected gate');
    expect(weakR.score).toBeLessThan(strongR.score);
  });

  it('score equals the weighted sum of factor scores', () => {
    const r = computeConfidence(strong);
    if (r.insufficient) throw new Error('unexpected gate');
    const expected = Math.round(r.factors.reduce((a, f) => a + f.weight * f.score, 0));
    expect(r.score).toBe(expected);
  });

  it('unvalidated model scores 40 on calibration, one model scores 50 on agreement', () => {
    const r = computeConfidence({ ...strong, modelBrier: null, modelSpread: null });
    if (r.insufficient) throw new Error('unexpected gate');
    expect(r.factors.find((f) => f.key === 'MODEL_CALIBRATION')?.score).toBe(40);
    expect(r.factors.find((f) => f.key === 'MODEL_AGREEMENT')?.score).toBe(50);
  });

  it('gate: no odds', () => {
    const r = computeConfidence({ ...strong, oddsAvailable: false });
    expect(r).toEqual({ insufficient: true, reasons: [expect.stringContaining('no price')] });
  });

  it('gate: stale or unknown-age odds', () => {
    expect(computeConfidence({ ...strong, oddsAgeMinutes: 30 }).insufficient).toBe(true);
    expect(computeConfidence({ ...strong, oddsAgeMinutes: null }).insufficient).toBe(true);
  });

  it('gate: lineup and role both unknown', () => {
    expect(computeConfidence({ ...strong, lineupStatus: 'UNKNOWN', roleCertainty: 'UNKNOWN' }).insufficient).toBe(true);
    expect(computeConfidence({ ...strong, lineupStatus: 'UNKNOWN', roleCertainty: 'INFERRED' }).insufficient).toBe(false);
  });

  it('gate: sample too small, several gates reported together', () => {
    const r = computeConfidence({ ...strong, sampleSize: 2, oddsAvailable: false });
    expect(r.insufficient).toBe(true);
    if (r.insufficient) expect(r.reasons).toHaveLength(2);
  });
});
