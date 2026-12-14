import { describe, expect, it } from 'vitest';
import { backdropBusyness } from './AppearanceProvider';

describe('backdropBusyness', () => {
  it('is calm only for the default preset', () => {
    expect(backdropBusyness('STRIPES')).toBe('calm');
  });

  it('is busy for a custom picture and a chosen colour', () => {
    expect(backdropBusyness('CUSTOM')).toBe('busy');
    expect(backdropBusyness('COLOR')).toBe('busy');
  });
});
