import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PriceScale, priceGapLabel } from './PriceScale';

describe('priceGapLabel', () => {
  it('writes the gap in plain words, from decimal strings', () => {
    expect(priceGapLabel('0.54', '0.52')).toBe('2 points above the price');
    expect(priceGapLabel('0.50', '0.515')).toBe('1.5 points below the price');
    expect(priceGapLabel('0.51', '0.50')).toBe('1 point above the price');
    expect(priceGapLabel('0.5', '0.50')).toBe('Same as the price');
    // Floats would say 0.30000000000000004 - 0.1; Decimal is exact.
    expect(priceGapLabel('0.3', '0.1')).toBe('20 points above the price');
  });

  it('says nothing for missing or impossible chances', () => {
    expect(priceGapLabel(null, '0.5')).toBeNull();
    expect(priceGapLabel('1.2', '0.5')).toBeNull();
    expect(priceGapLabel('abc', '0.5')).toBeNull();
  });
});

describe('PriceScale', () => {
  it('puts both chances and the gap into the spoken reading', () => {
    render(<PriceScale ourChance="0.54" impliedChance="0.52" />);
    expect(screen.getByRole('img')).toHaveAccessibleName(
      'Chance it wins, from 0 to 100 percent. The price says 52%. Our estimate 54%. 2 points above the price',
    );
  });
});
