import { describe, expect, it } from 'vitest';
import { betYield, brierScore, calibrationBuckets, closingLineValue, logLoss, roi, wilsonInterval } from './metrics.js';

describe('metrics', () => {
  it('Brier score known values', () => {
    expect(brierScore(['0.5', '0.5'], [1, 0])).toBe('0.2500');
    expect(brierScore(['1', '0'], [1, 0])).toBe('0.0000');
    // (0.8-1)^2 = 0.04, (0.3-0)^2 = 0.09, mean 0.065
    expect(brierScore(['0.8', '0.3'], [true, false])).toBe('0.0650');
  });

  it('log loss known values and clipping', () => {
    // -ln(0.5) = 0.693147...
    expect(logLoss(['0.5'], [1])).toBe('0.6931');
    // -(ln 0.8 + ln 0.7) / 2 = (0.22314 + 0.35667) / 2 = 0.28991
    expect(logLoss(['0.8', '0.3'], [1, 0])).toBe('0.2899');
    // Clipped at 1e-15: -ln(1e-15) = 34.5388
    expect(logLoss(['0'], [1])).toBe('34.5388');
  });

  it('rejects mismatched or empty inputs', () => {
    expect(() => brierScore(['0.5'], [1, 0])).toThrow();
    expect(() => logLoss([], [])).toThrow();
  });

  it('calibration buckets', () => {
    const b = calibrationBuckets(['0.05', '0.15', '0.12', '0.95', '1'], [0, 1, 0, 1, 1], 10);
    expect(b).toHaveLength(10);
    expect(b[0]).toEqual({ bin: 0, lower: '0.0000', upper: '0.1000', count: 1, meanPredicted: '0.0500', observedFrequency: '0.0000' });
    expect(b[1]).toMatchObject({ count: 2, meanPredicted: '0.1350', observedFrequency: '0.5000' });
    expect(b[5]).toMatchObject({ count: 0, meanPredicted: null, observedFrequency: null });
    expect(b[9]).toMatchObject({ count: 2, meanPredicted: '0.9750', observedFrequency: '1.0000' });
  });

  it('ROI and yield', () => {
    expect(roi('12.50', '250.00')).toBe('0.0500');
    expect(roi('5', '0')).toBeNull();
    expect(
      betYield([
        { stake: '10.00', payout: '25.00' },
        { stake: '10.00', payout: '0.00' },
      ]),
    ).toBe('0.2500');
    expect(betYield([])).toBeNull();
  });

  it('closing line value', () => {
    expect(closingLineValue('5.00', '4.00')).toBe('0.2500');
    expect(closingLineValue('2.00', '2.20')).toBe('-0.0909');
  });

  it('Wilson interval known values', () => {
    // 50 of 100 at 95%: about 0.4038 to 0.5962
    expect(wilsonInterval(50, 100)).toEqual({ lower: '0.4038', upper: '0.5962' });
    expect(wilsonInterval(0, 0)).toEqual({ lower: '0.0000', upper: '1.0000' });
    const zero = wilsonInterval(0, 10);
    expect(zero.lower).toBe('0.0000');
    expect(Number(zero.upper)).toBeCloseTo(0.2775, 3);
    expect(() => wilsonInterval(5, 3)).toThrow();
  });
});
