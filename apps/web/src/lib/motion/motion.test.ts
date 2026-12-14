import { afterEach, describe, expect, it, vi } from 'vitest';
import { decimalDirection, diffDecimalString } from './decimalDiff';
import { deadlineProgress } from './useDeadlineProgress';
import { getMotionPreference } from './preference';
import { exitDuration, staggerDelay } from './tokens';
import { flipDelta, isIdentity } from './useFlip';
import { startViewTransition } from './viewTransition';

describe('diffDecimalString', () => {
  it('marks only the changed characters, aligned on the right', () => {
    expect(diffDecimalString('2.24', '2.30')).toEqual([
      { char: '2', changed: false },
      { char: '.', changed: false },
      { char: '3', changed: true, prev: '2' },
      { char: '0', changed: true, prev: '4' },
    ]);
  });

  it('keeps the decimals still when the whole part grows', () => {
    const d = diffDecimalString('9.50', '10.50');
    expect(d.map((c) => c.char).join('')).toBe('10.50');
    expect(d.map((c) => c.changed)).toEqual([true, true, false, false, false]);
  });

  it('always spells the exact new string, never a number', () => {
    for (const [a, b] of [
      ['EUR 545.88', 'EUR 1,045.88'],
      ['0.10', '0.1'],
      ['1e3', '1000'],
      ['', '3.00'],
    ] as const) {
      expect(diffDecimalString(a, b).map((c) => c.char).join('')).toBe(b);
    }
  });

  it('treats a first render as unchanged', () => {
    expect(diffDecimalString(null, '2.24').every((c) => !c.changed)).toBe(true);
  });
});

describe('decimalDirection', () => {
  it('compares with Decimal, not JS floats', () => {
    expect(decimalDirection('2.24', '2.30')).toBe('up');
    expect(decimalDirection('2.30', '2.24')).toBe('down');
    expect(decimalDirection('2.30', '2.3')).toBe('same');
    // 0.1 + 0.2 style precision would fool a float comparison.
    expect(decimalDirection('0.30000000000000000001', '0.3')).toBe('down');
    expect(decimalDirection('10.5', '9.95')).toBe('down');
  });

  it('returns same for invalid input', () => {
    expect(decimalDirection('abc', '2')).toBe('same');
    expect(decimalDirection(null, '2')).toBe('same');
    expect(decimalDirection('2', 'EUR 3')).toBe('same');
    expect(decimalDirection('Infinity', '2')).toBe('same');
  });
});

describe('deadlineProgress (time-left line maths)', () => {
  it('starts a drain at the right point with a negative delay', () => {
    expect(deadlineProgress(10_000, 10_000, 3_000)).toEqual({ remainingMs: 7_000, fraction: 0.7, delay: '-3000ms' });
  });

  it('is full at the start and empty at and after the deadline', () => {
    expect(deadlineProgress(10_000, 10_000, 0)).toMatchObject({ remainingMs: 10_000, fraction: 1, delay: '-0ms' });
    expect(deadlineProgress(10_000, 10_000, 10_000)).toMatchObject({ remainingMs: 0, fraction: 0, delay: '-10000ms' });
    expect(deadlineProgress(10_000, 10_000, 12_000)).toMatchObject({ remainingMs: 0, fraction: 0 });
  });

  it('never reports more time than the window', () => {
    expect(deadlineProgress(50_000, 10_000, 0).remainingMs).toBe(10_000);
  });
});

describe('motion tokens', () => {
  it('caps the stagger at 200 ms (six items move)', () => {
    expect([0, 1, 2, 5, 6, 20].map(staggerDelay)).toEqual([0, 40, 80, 200, 200, 200]);
  });

  it('runs exits at 60 percent of the entrance', () => {
    expect(exitDuration(220)).toBe(132);
    expect(exitDuration(380)).toBe(228);
  });
});

describe('flipDelta', () => {
  it('is the transform that puts the element back where it was', () => {
    expect(flipDelta({ left: 10, top: 20, width: 100, height: 40 }, { left: 30, top: 20, width: 50, height: 40 })).toEqual({
      dx: -20,
      dy: 0,
      sx: 2,
      sy: 1,
    });
    expect(isIdentity(flipDelta({ left: 1, top: 1, width: 10, height: 10 }, { left: 1.2, top: 1, width: 10, height: 10 }))).toBe(true);
  });
});

describe('motion preference', () => {
  afterEach(() => {
    delete document.documentElement.dataset.motion;
    vi.unstubAllGlobals();
  });

  it('follows the Settings choice first', () => {
    document.documentElement.dataset.motion = 'reduced';
    expect(getMotionPreference()).toBe('reduced');
    document.documentElement.dataset.motion = 'full';
    expect(getMotionPreference()).toBe('full');
  });

  it('follows the device when the choice is system', () => {
    document.documentElement.dataset.motion = 'system';
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} }));
    expect(getMotionPreference()).toBe('reduced');
  });

  it('startViewTransition runs the update directly when reduced', async () => {
    document.documentElement.dataset.motion = 'reduced';
    const vt = vi.fn();
    (document as unknown as { startViewTransition: unknown }).startViewTransition = vt;
    const fn = vi.fn();
    await startViewTransition(fn);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(vt).not.toHaveBeenCalled();
    delete (document as unknown as { startViewTransition?: unknown }).startViewTransition;
  });
});
