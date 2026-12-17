import { afterEach, describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { CompareIllustration, DecideIllustration, TrackIllustration, WatchIllustration } from './StepIllustrations';
import { resetSessionSeen } from '../../../lib/motion/sessionSeen';

afterEach(() => {
  delete document.documentElement.dataset.motion;
  resetSessionSeen();
});

const all = [WatchIllustration, CompareIllustration, DecideIllustration, TrackIllustration];

describe('Help step illustrations', () => {
  it('spend amber on exactly one signal element per drawing and stay hidden from screen readers', () => {
    for (const Ill of all) {
      const { container, unmount } = render(<Ill />);
      const svg = container.querySelector('svg')!;
      expect(svg).toHaveAttribute('aria-hidden', 'true');
      expect(svg.querySelectorAll('.help-ill__signal, .help-ill__signal-fill')).toHaveLength(1);
      unmount();
    }
  });

  it('is static under reduced motion (no draw-in)', () => {
    document.documentElement.dataset.motion = 'reduced';
    const { container } = render(<WatchIllustration />);
    expect(container.querySelector('svg')).toHaveAttribute('data-draw', 'done');
  });

  it('draws in when motion is full and the drawing is in view', () => {
    document.documentElement.dataset.motion = 'full';
    const { container } = render(<CompareIllustration />);
    // jsdom has no IntersectionObserver, so the drawing counts as in view at once.
    expect(container.querySelector('svg')).toHaveAttribute('data-draw', 'play');
  });
});
