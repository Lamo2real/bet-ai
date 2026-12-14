import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SampleRuler, hereText, rulerTicks, rulerTop } from './SampleRuler';

describe('rulerTicks', () => {
  it('labels powers of ten and then the target', () => {
    expect(rulerTicks(7700)).toEqual([1, 10, 100, 1000, 7700]);
    expect(rulerTicks(2500)).toEqual([1, 10, 100, 1000, 2500]);
  });

  it('leaves out a power that would collide with the target', () => {
    expect(rulerTicks(1200)).toEqual([1, 10, 100, 1200]);
    expect(rulerTicks(100)).toEqual([1, 10, 100]);
  });
});

describe('rulerTop and hereText', () => {
  it('uses the rounded target, or a power of ten when there is none', () => {
    expect(rulerTop(3, 7712)).toBe(7700);
    expect(rulerTop(0, null)).toBe(100);
    expect(rulerTop(420, null)).toBe(1000);
  });

  it('says where you are in plain words', () => {
    expect(hereText(0)).toBe('You are here: no finished bets yet');
    expect(hereText(1)).toBe('You are here: 1 finished bet');
    expect(hereText(1234)).toBe('You are here: 1,234 finished bets');
  });
});

describe('SampleRuler', () => {
  const facts = { settled: 3, betsNeeded: 7712, betsNeededBasis: null, betsNeededEdge: null, avgOdds: null } as const;

  it('draws one amber marker, a target tick and a start stub, and speaks the whole reading', () => {
    const { container } = render(<SampleRuler e={facts} drawId="t-ruler-1" />);
    expect(screen.getByRole('img', { name: 'Finished bets, on a scale from 1 to about 7,700 needed. You are here: 3 finished bets' })).toBeInTheDocument();
    expect(container.querySelectorAll('.tick-scale__marker--accent')).toHaveLength(1);
    expect(container.querySelector('.tick-scale__target')).not.toBeNull();
    expect(container.querySelector('.tick-scale__stub')).not.toBeNull();
    expect(screen.getByText('3 of about 7,700 needed')).toBeInTheDocument();
    expect([...container.querySelectorAll('.tick-scale__label')].map((n) => n.textContent)).toEqual(['1', '10', '100', '1,000', '7,700']);
  });

  it('is drawn at once (no draw-in) under reduced motion', () => {
    document.documentElement.dataset.motion = 'reduced';
    try {
      const { container } = render(<SampleRuler e={facts} drawId="t-ruler-2" />);
      expect(container.querySelector('.tick-scale')).toHaveAttribute('data-draw', 'done');
    } finally {
      delete document.documentElement.dataset.motion;
    }
  });
});
