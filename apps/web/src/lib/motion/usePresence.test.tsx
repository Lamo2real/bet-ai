import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { usePresence } from './usePresence';

function Box({ open, onExitStart }: { open: boolean; onExitStart?: () => void }) {
  const { mounted, state, ref } = usePresence<HTMLDivElement>(open, { exitMs: 140, onExitStart });
  return mounted ? (
    <div ref={ref} data-testid="box" data-state={state}>
      box
    </div>
  ) : null;
}

describe('usePresence', () => {
  it('mounts on open and settles to "open" when no animation runs (reduced motion, tests)', () => {
    const { rerender } = render(<Box open={false} />);
    expect(screen.queryByTestId('box')).toBeNull();
    rerender(<Box open />);
    expect(screen.getByTestId('box')).toHaveAttribute('data-state', 'open');
  });

  it('calls onExitStart once at the start of the exit, then unmounts', () => {
    const onExitStart = vi.fn();
    const { rerender } = render(<Box open onExitStart={onExitStart} />);
    rerender(<Box open={false} onExitStart={onExitStart} />);
    expect(onExitStart).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('box')).toBeNull();
  });

  it('waits for a running exit animation, with a safety cap', async () => {
    vi.useFakeTimers();
    let resolve: () => void = () => undefined;
    const finished = new Promise<void>((r) => {
      resolve = r;
    });
    const anim = { playState: 'running', pending: false, finished } as unknown as Animation;
    const orig = HTMLElement.prototype.getAnimations;
    HTMLElement.prototype.getAnimations = function () {
      return this.getAttribute('data-state') === 'closing' ? [anim] : [];
    };
    try {
      const { rerender } = render(<Box open />);
      rerender(<Box open={false} />);
      expect(screen.getByTestId('box')).toHaveAttribute('data-state', 'closing');
      // Safety: gone by exitMs + 100 even if the animation never reports back.
      await act(async () => {
        vi.advanceTimersByTime(240);
      });
      expect(screen.queryByTestId('box')).toBeNull();
      resolve();
    } finally {
      HTMLElement.prototype.getAnimations = orig;
      vi.useRealTimers();
    }
  });

  it('re-opening during the exit goes back to entering', () => {
    const orig = HTMLElement.prototype.getAnimations;
    const never = new Promise<void>(() => undefined);
    HTMLElement.prototype.getAnimations = function () {
      return this.getAttribute('data-state') === 'closing' ? [{ playState: 'running', pending: false, finished: never } as unknown as Animation] : [];
    };
    try {
      const { rerender } = render(<Box open />);
      rerender(<Box open={false} />);
      expect(screen.getByTestId('box')).toHaveAttribute('data-state', 'closing');
      rerender(<Box open />);
      expect(screen.getByTestId('box')).toHaveAttribute('data-state', 'open');
    } finally {
      HTMLElement.prototype.getAnimations = orig;
    }
  });
});
