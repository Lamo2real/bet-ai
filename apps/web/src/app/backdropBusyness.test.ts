import { describe, expect, it } from 'vitest';
import { backdropBusyness } from './AppearanceProvider';

describe('backdropBusyness', () => {
  it('is calm only for the default preset (Night lines)', () => {
    expect(backdropBusyness('STRIPES')).toBe('calm');
  });

  it('is busy for every other preset, a custom picture and a chosen colour', () => {
    for (const p of ['CITY', 'SILK', 'EMBER', 'CODE', 'CUSTOM', 'COLOR'] as const) expect(backdropBusyness(p)).toBe('busy');
  });

  it('is calm when the custom picture is not on this device (the default is shown)', () => {
    expect(backdropBusyness('CUSTOM', { customMissing: true })).toBe('calm');
    expect(backdropBusyness('COLOR', { customMissing: true })).toBe('busy');
  });
});
