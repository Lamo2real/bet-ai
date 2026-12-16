import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { BRAND_GRID, BrandLockup, BrandMark } from './Brand';

/** [x, y, width, height] of each rect, in modules. */
function rects(svg: SVGElement) {
  return [...svg.querySelectorAll('rect')].map((r) => ['x', 'y', 'width', 'height'].map((a) => Number(r.getAttribute(a))));
}

describe('BrandMark', () => {
  it('is one line and one tick on the 9 x 8 module grid', () => {
    const { container } = render(<BrandMark />);
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('viewBox')).toBe(`0 0 ${BRAND_GRID.width} ${BRAND_GRID.height}`);
    expect(rects(svg)).toEqual([
      [0, 7, 9, 1], // the line, full width, along the bottom
      [5, 0, 2, 7], // the tick, standing on the line, off centre
    ]);
    expect(svg.querySelector('.brand-mark__line')).not.toBeNull();
    expect(svg.querySelector('.brand-mark__tick')).not.toBeNull();
  });

  it('is decorative and never takes focus', () => {
    const { container } = render(<BrandMark />);
    const svg = container.querySelector('svg')!;
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('focusable', 'false');
  });

  it.each([16, 24, 32] as const)('sizes by its height token (%i px, whole-pixel modules)', (size) => {
    const { container } = render(<BrandMark size={size} />);
    const svg = container.querySelector('svg')!;
    expect(svg.style.getPropertyValue('--brand-mark-h')).toBe(`${size}px`);
    expect(size % BRAND_GRID.height).toBe(0);
  });

  it('marks one colour use, so the tick takes currentColor', () => {
    const { container, rerender } = render(<BrandMark />);
    expect(container.querySelector('svg')).not.toHaveAttribute('data-mono');
    rerender(<BrandMark mono />);
    expect(container.querySelector('svg')).toHaveAttribute('data-mono', 'true');
  });
});

describe('BrandLockup', () => {
  it('sets the wordmark in lowercase next to the mark', () => {
    const { container } = render(<BrandLockup />);
    expect(container.querySelector('.brand-lockup__word')).toHaveTextContent(/^bet-ai$/);
    expect(container.querySelector('.brand-lockup svg.brand-mark')).not.toBeNull();
  });

  it('can show the mark alone', () => {
    const { container } = render(<BrandLockup markOnly />);
    expect(container.querySelector('.brand-lockup__word')).toBeNull();
    expect(container.querySelector('svg.brand-mark')).not.toBeNull();
  });

  it('inside a home link, the link is named "bet-ai, Home"', () => {
    render(
      <MemoryRouter>
        <a href="/" aria-label="bet-ai, Home">
          <BrandLockup />
        </a>
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'bet-ai, Home' })).toBeInTheDocument();
  });
});
