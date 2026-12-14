import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { TickFigure } from './TickFigure';
import { TimeLeftLine } from './TimeLeftLine';
import { Badge } from './Badge';
import { Spinner } from './Spinner';
import { TickScale, scalePosition } from './TickScale';
import { BottomSheet } from './BottomSheet';
import { ToastProvider, useToast } from './Toast';

afterEach(() => {
  delete document.documentElement.dataset.motion;
  vi.useRealTimers();
});

describe('TickFigure', () => {
  it('gives screen readers only the exact final string', () => {
    const { rerender, container } = render(<TickFigure value="2.24" announce />);
    rerender(<TickFigure value="2.30" announce showDirection />);
    const live = container.querySelector('[aria-live="polite"]');
    expect(live).toHaveTextContent(/^2\.30$/);
    // Everything else (the rolling copy and the direction cue) is hidden from assistive tech.
    const visibleToAt = [...container.querySelectorAll('.tick-figure > *')].filter((el) => el.getAttribute('aria-hidden') !== 'true');
    expect(visibleToAt).toHaveLength(1);
    expect(visibleToAt[0]).toHaveTextContent('2.30');
  });

  it('lands on the exact server string and rolls only the changed characters', () => {
    const { rerender, container } = render(<TickFigure value="EUR 545.88" decimal="545.88" />);
    rerender(<TickFigure value="EUR 545.90" decimal="545.90" />);
    const news = [...container.querySelectorAll('.tick-figure__new')].map((n) => n.textContent).join('');
    expect(news).toBe('EUR 545.90');
    const changed = [...container.querySelectorAll('.tick-figure__char.is-changed .tick-figure__new')].map((n) => n.textContent);
    expect(changed).toEqual(['9', '0']);
  });

  it('shows the direction as an arrow and a word, decided with Decimal', () => {
    const { rerender, container } = render(<TickFigure value="2.24" showDirection />);
    rerender(<TickFigure value="2.10" showDirection />);
    expect(container.querySelector('.tick-figure__dir')).toHaveTextContent('down');
    expect(container.querySelector('.tick-figure__dir svg')).not.toBeNull();
  });

  it('does not animate when frozen or reduced', () => {
    document.documentElement.dataset.motion = 'reduced';
    const { rerender, container } = render(<TickFigure value="2.24" />);
    rerender(<TickFigure value="2.30" />);
    expect(container.querySelector('.tick-figure')).toHaveAttribute('data-frozen');
    expect(container.querySelectorAll('.is-changed')).toHaveLength(0);
  });
});

describe('TimeLeftLine', () => {
  it('starts a deadline drain at the right point and is hidden from assistive tech', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const { container } = render(<TimeLeftLine deadline={1_000_000 + 7_000} windowMs={10_000} />);
    const line = container.querySelector('.time-left') as HTMLElement;
    expect(line).toHaveAttribute('aria-hidden', 'true');
    expect(line.style.getPropertyValue('--tll-delay')).toBe('-3000ms');
    expect(line.style.getPropertyValue('--tll-window')).toBe('10000ms');
  });

  it('a deadline line never pauses; an owned one can', () => {
    const { container, rerender } = render(<TimeLeftLine deadline={Date.now() + 5000} windowMs={10_000} paused />);
    expect(container.querySelector('.time-left')).not.toHaveAttribute('data-paused');
    rerender(<TimeLeftLine windowMs={8000} paused />);
    expect(container.querySelector('.time-left')).toHaveAttribute('data-paused');
  });

  it('is static under reduced motion', () => {
    document.documentElement.dataset.motion = 'reduced';
    const { container } = render(<TimeLeftLine windowMs={8000} />);
    expect(container.querySelector('.time-left')).toHaveAttribute('data-static');
  });
});

describe('Badge', () => {
  it('caps the shown number but speaks the full count', () => {
    render(<Badge count={19} label="picks waiting" max={9} />);
    expect(screen.getByText('9+')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('19 picks waiting')).toBeInTheDocument();
  });

  it('is hidden at zero', () => {
    const { container } = render(<Badge count={0} label="unread" />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('Spinner', () => {
  it('shows static dots and the word under reduced motion', () => {
    document.documentElement.dataset.motion = 'reduced';
    render(<Spinner />);
    expect(screen.getByRole('status')).toHaveTextContent('Working');
    expect(document.querySelector('.spinner__ring')).toBeNull();
  });
});

describe('TickScale', () => {
  it('reads as one image with the whole reading in words', () => {
    render(
      <TickScale
        label="Chance it wins"
        markers={[
          { id: 'a', value: 54, tone: 'accent', label: 'Our estimate 54%' },
          { id: 'b', value: 52, tone: 'plain', label: 'The price says 52%' },
        ]}
        gapLabel="2 points above the price"
      />,
    );
    expect(screen.getByRole('img')).toHaveAccessibleName('Chance it wins. Our estimate 54%. The price says 52%. 2 points above the price');
  });

  it('places log ticks by log10', () => {
    expect(scalePosition(1, 'log', 10_000)).toBe(0);
    expect(scalePosition(100, 'log', 10_000)).toBe(50);
    expect(scalePosition(10_000, 'log', 10_000)).toBe(100);
    expect(scalePosition(150, 'linear')).toBe(100);
  });
});

describe('BottomSheet', () => {
  it('has a presentation backdrop and no drag unless asked', () => {
    render(
      <BottomSheet open onClose={() => undefined} title="Filter picks">
        body
      </BottomSheet>,
    );
    const backdrop = document.querySelector('.overlay-backdrop');
    expect(backdrop).toHaveAttribute('role', 'presentation');
    expect(backdrop).toHaveAttribute('aria-hidden', 'true');
    expect(document.querySelector('.sheet__handle--drag')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Filter picks' })).toHaveAttribute('data-state', 'open');
  });

  it('keeps a sticky footer outside the scrolling body', () => {
    render(
      <BottomSheet open onClose={() => undefined} title="Sheet" stickyFooter={<button type="button">Done</button>}>
        body
      </BottomSheet>,
    );
    const footer = document.querySelector('.sheet__footer');
    expect(footer).toContainElement(screen.getByRole('button', { name: 'Done' }));
    expect(document.querySelector('.sheet__body')).not.toContainElement(footer as HTMLElement);
  });
});

function ToastButton({ deadline }: { deadline: number }) {
  const { toast } = useToast();
  return (
    <button type="button" onClick={() => toast({ title: 'Skipped. No bet placed.', duration: 10_000, deadline, action: { label: 'Undo', onClick: () => undefined } })}>
      go
    </button>
  );
}

describe('Toast with a deadline', () => {
  it('owns dismissal: it goes at the deadline even while hovered', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    render(
      <ToastProvider>
        <ToastButton deadline={10_000} />
      </ToastProvider>,
    );
    act(() => screen.getByRole('button', { name: 'go' }).click());
    const toast = screen.getByRole('status');
    act(() => {
      toast.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
      toast.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(9_999);
    });
    expect(screen.queryByText('Skipped. No bet placed.')).not.toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(2);
    });
    expect(screen.queryByText('Skipped. No bet placed.')).toBeNull();
  });
});

function DeadlineOnlyToast({ deadline, windowMs }: { deadline: number; windowMs?: number }) {
  const { toast } = useToast();
  return (
    <button type="button" onClick={() => toast({ title: 'Undo window', deadline, windowMs, action: { label: 'Undo', onClick: () => undefined } })}>
      raise
    </button>
  );
}

describe('Toast deadline window (no duration given)', () => {
  it('sizes the time-left line from raise to deadline, not the 8 s action default', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    render(
      <ToastProvider>
        <DeadlineOnlyToast deadline={10_000} />
      </ToastProvider>,
    );
    act(() => screen.getByRole('button', { name: 'raise' }).click());
    const line = document.querySelector('.toast__time') as HTMLElement;
    expect(line.style.getPropertyValue('--tll-window')).toBe('10000ms');
    expect(line.style.getPropertyValue('--tll-delay')).toBe('-0ms');
  });

  it('uses an explicit windowMs when the toast is raised part way through the window', () => {
    vi.useFakeTimers();
    vi.setSystemTime(4_000);
    render(
      <ToastProvider>
        <DeadlineOnlyToast deadline={10_000} windowMs={10_000} />
      </ToastProvider>,
    );
    act(() => screen.getByRole('button', { name: 'raise' }).click());
    const line = document.querySelector('.toast__time') as HTMLElement;
    expect(line.style.getPropertyValue('--tll-window')).toBe('10000ms');
    expect(line.style.getPropertyValue('--tll-delay')).toBe('-4000ms');
  });
});

describe('SlidingIndicator on first mount', () => {
  it('measures the selected item on the first render, not only after a change', async () => {
    const { useRef } = await import('react');
    const { SlidingIndicator } = await import('./SlidingIndicator');
    document.documentElement.dataset.motion = 'full';
    function Track() {
      const ref = useRef<HTMLDivElement>(null);
      return (
        <div ref={ref}>
          <SlidingIndicator containerRef={ref} selector='[aria-current="page"]' selectedKey="/" axis="y" />
          <a href="/" aria-current="page">
            Home
          </a>
        </div>
      );
    }
    const { container } = render(<Track />);
    await act(async () => {});
    expect(container.querySelector('.sliding-indicator')).not.toBeNull();
    expect(container.firstElementChild).toHaveAttribute('data-indicator');
  });

  it('renders nothing under reduced motion (the per-item fill swaps instantly)', async () => {
    const { useRef } = await import('react');
    const { SlidingIndicator } = await import('./SlidingIndicator');
    document.documentElement.dataset.motion = 'reduced';
    function Track() {
      const ref = useRef<HTMLDivElement>(null);
      return (
        <div ref={ref}>
          <SlidingIndicator containerRef={ref} selector='[aria-current="page"]' selectedKey="/" />
          <a href="/" aria-current="page">
            Home
          </a>
        </div>
      );
    }
    const { container } = render(<Track />);
    await act(async () => {});
    expect(container.querySelector('.sliding-indicator')).toBeNull();
  });
});
