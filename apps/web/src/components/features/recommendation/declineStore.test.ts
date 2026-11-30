import { afterEach, describe, expect, it, vi } from 'vitest';
import { UNDO_WINDOW_MS, flushDeclines, resetDeclines, scheduleDecline, setDeclineReason, undoDecline } from './declineStore';

afterEach(() => {
  resetDeclines();
  vi.useRealTimers();
});

describe('declineStore', () => {
  it('keeps the undo window at 10 seconds (PRD AC-77)', () => {
    expect(UNDO_WINDOW_MS).toBe(10_000);
  });

  it('sends after the window with the reason', () => {
    vi.useFakeTimers();
    const send = vi.fn();
    scheduleDecline('a', send);
    setDeclineReason('a', 'TOO_RISKY');
    vi.advanceTimersByTime(UNDO_WINDOW_MS - 1);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2);
    expect(send).toHaveBeenCalledWith('a', 'TOO_RISKY', { keepalive: false });
  });

  it('sends every pending skip with keepalive when the page is leaving', () => {
    vi.useFakeTimers();
    const a = vi.fn();
    const b = vi.fn();
    scheduleDecline('a', a);
    scheduleDecline('b', b);
    undoDecline('b');
    window.dispatchEvent(new Event('pagehide'));
    expect(a).toHaveBeenCalledWith('a', undefined, { keepalive: true });
    expect(b).not.toHaveBeenCalled();
    // Not sent a second time when the timer would have fired.
    vi.advanceTimersByTime(UNDO_WINDOW_MS + 1);
    expect(a).toHaveBeenCalledTimes(1);
  });

  it('sends pending skips when the tab becomes hidden', () => {
    vi.useFakeTimers();
    const a = vi.fn();
    scheduleDecline('a', a);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    expect(a).toHaveBeenCalledWith('a', undefined, { keepalive: true });
    flushDeclines();
    expect(a).toHaveBeenCalledTimes(1);
  });
});
