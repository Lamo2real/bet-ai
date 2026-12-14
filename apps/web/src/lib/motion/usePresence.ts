import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';

export type PresenceState = 'entering' | 'open' | 'closing';

export interface PresenceOptions {
  /** Expected exit length (the CSS exit is 140 ms). Unmounts by exitMs + 100 ms (at most 400 ms) even if animationend is missed. */
  exitMs?: number;
  /** Called once when the exit starts: return focus here, not after the exit. */
  onExitStart?: () => void;
}

export interface Presence<T extends HTMLElement> {
  /** Render the element while true. */
  mounted: boolean;
  /** Put this on the element as data-state; CSS keys its entrance and exit on it. */
  state: PresenceState;
  ref: RefObject<T | null>;
}

/** Hard cap so a missed animationend can never keep an overlay on screen. */
export const PRESENCE_SAFETY_MS = 400;

function runningAnimations(el: HTMLElement | null): Animation[] | null {
  if (!el || typeof el.getAnimations !== 'function') return null;
  // getAnimations flushes styles, so a CSS animation started by the new data-state is already listed.
  return el.getAnimations().filter((a) => a.playState === 'running' || a.pending);
}

/**
 * Enter and exit for overlays (sheets, dialogs, popovers, toasts).
 *
 * open true: mount with state "entering", then "open" once the element's own animations finish.
 * open false: state "closing" (onExitStart fires now), unmount when the exit animation finishes, or
 * after min(exitMs, 400) ms at the latest. With no running animation (reduced motion, tests) every
 * step is immediate.
 */
export function usePresence<T extends HTMLElement = HTMLElement>(open: boolean, options: PresenceOptions = {}): Presence<T> {
  const ref = useRef<T | null>(null);
  const [mounted, setMounted] = useState(open);
  const [state, setState] = useState<PresenceState>(open ? 'entering' : 'closing');
  const exitStartRef = useRef(options.onExitStart);
  exitStartRef.current = options.onExitStart;
  // A little slack over the CSS exit, never more than the safety cap.
  const exitMs = Math.min((options.exitMs ?? PRESENCE_SAFETY_MS) + 100, PRESENCE_SAFETY_MS);

  // Drive the state from `open`. Adjusting state during render keeps mount and data-state in one commit.
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setMounted(true);
      setState('entering');
    } else if (mounted) {
      setState('closing');
    }
  }

  const finish = useCallback((cancelled: { current: boolean }, then: () => void) => {
    const anims = runningAnimations(ref.current);
    if (!anims || anims.length === 0) {
      then();
      return () => undefined;
    }
    const timer = setTimeout(() => {
      if (!cancelled.current) then();
    }, PRESENCE_SAFETY_MS);
    void Promise.all(anims.map((a) => a.finished.catch(() => undefined))).then(() => {
      clearTimeout(timer);
      if (!cancelled.current) then();
    });
    return () => clearTimeout(timer);
  }, []);

  useLayoutEffect(() => {
    if (!mounted) return;
    const cancelled = { current: false };
    let cleanup: () => void = () => undefined;
    if (state === 'entering') {
      cleanup = finish(cancelled, () => setState('open'));
    } else if (state === 'closing') {
      exitStartRef.current?.();
      const anims = runningAnimations(ref.current);
      if (!anims || anims.length === 0) {
        setMounted(false);
      } else {
        const timer = setTimeout(() => {
          if (!cancelled.current) setMounted(false);
        }, exitMs);
        void Promise.all(anims.map((a) => a.finished.catch(() => undefined))).then(() => {
          clearTimeout(timer);
          if (!cancelled.current) setMounted(false);
        });
        cleanup = () => clearTimeout(timer);
      }
    }
    return () => {
      cancelled.current = true;
      cleanup();
    };
  }, [mounted, state, finish, exitMs]);

  return { mounted, state, ref };
}
