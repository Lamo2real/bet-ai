import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { render, screen } from '@testing-library/react';
import { CalibrationChart } from './CalibrationChart';
import { resetSessionSeen } from '../../../lib/motion/sessionSeen';

const buckets = [
  { bucket: '0 to 10%', predicted: '0.0500', observed: '0.0600', count: 12 },
  { bucket: '40 to 50%', predicted: '0.4500', observed: '0.4400', count: 9 },
];

afterEach(() => {
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.motion;
  resetSessionSeen();
});

describe('CalibrationChart', () => {
  it('is static under reduced motion (no draw-in)', () => {
    document.documentElement.dataset.motion = 'reduced';
    const { container } = render(<CalibrationChart buckets={buckets} />);
    expect(container.querySelector('.calib__plot')).toHaveAttribute('data-draw', 'done');
  });

  it('draws in once per session, and never again on a later mount', () => {
    document.documentElement.dataset.motion = 'full';
    let fire: (() => void) | null = null;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: IntersectionObserverCallback) {
          fire = () => cb([{ isIntersecting: true, intersectionRatio: 1 } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
        }
        observe() {}
        disconnect() {}
      },
    );
    const first = render(<CalibrationChart buckets={buckets} />);
    expect(first.container.querySelector('.calib__plot')).toHaveAttribute('data-draw', 'pending');
    act(() => fire?.());
    expect(first.container.querySelector('.calib__plot')).toHaveAttribute('data-draw', 'play');
    first.unmount();
    const again = render(<CalibrationChart buckets={buckets} />);
    expect(again.container.querySelector('.calib__plot')).toHaveAttribute('data-draw', 'done');
  });

  it('calls them estimates on finished matches, never finished bets', () => {
    const { container } = render(<CalibrationChart buckets={buckets} />);
    expect(container.querySelector('desc')).toHaveTextContent('group of estimates on finished matches');
    expect(container.querySelector('desc')).toHaveTextContent('21 estimates in total');
    expect(container.textContent).not.toMatch(/\bbets\b/i);
  });

  it('keeps every dot the same radius (growth is a transform, never r)', () => {
    const { container } = render(<CalibrationChart buckets={buckets} />);
    const dots = [...container.querySelectorAll('.calib__dot')];
    expect(dots).toHaveLength(2);
    expect(dots.every((d) => d.getAttribute('r') === '5')).toBe(true);
    expect(screen.getByRole('img', { name: /0 to 10%: predicted 5%, really won 6%, 12 estimates/ })).toBeInTheDocument();
  });
});
