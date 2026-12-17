import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

const FOCUSABLE =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

export function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute('inert') && el.getAttribute('aria-hidden') !== 'true',
  );
}

/**
 * Keeps keyboard focus inside `ref` while active, closes on Escape, and puts
 * focus back where it was when the overlay closes.
 */
export function useFocusTrap(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  opts: { onEscape?: () => void; initialFocus?: RefObject<HTMLElement | null> } = {},
) {
  const onEscapeRef = useRef(opts.onEscape);
  onEscapeRef.current = opts.onEscape;
  const initialRef = opts.initialFocus;

  useEffect(() => {
    if (!active) return;
    const root = ref.current;
    if (!root) return;
    const previous = document.activeElement as HTMLElement | null;

    const first = initialRef?.current ?? focusableIn(root)[0] ?? root;
    first.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onEscapeRef.current?.();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusableIn(root);
      if (items.length === 0) {
        e.preventDefault();
        root.focus();
        return;
      }
      const firstEl = items[0]!;
      const lastEl = items[items.length - 1]!;
      const current = document.activeElement;
      if (e.shiftKey && (current === firstEl || current === root)) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && current === lastEl) {
        e.preventDefault();
        firstEl.focus();
      }
    };
    root.addEventListener('keydown', onKey);
    return () => {
      root.removeEventListener('keydown', onKey);
      if (previous && typeof previous.focus === 'function' && document.contains(previous)) previous.focus();
    };
  }, [active, ref, initialRef]);
}

/** Stop the page behind an overlay from scrolling. */
export function useScrollLock(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const { body } = document;
    const prev = body.style.overflow;
    body.style.overflow = 'hidden';
    return () => {
      body.style.overflow = prev;
    };
  }, [active]);
}

export function Portal({ children }: { children: ReactNode }) {
  if (typeof document === 'undefined') return null;
  return createPortal(children, document.body);
}

/**
 * Escape while an overlay is still entering (focus has not moved in yet, so the focus trap is not
 * listening). Use with the same handler as the trap's onEscape.
 */
export function useEscapeWhile(active: boolean, onEscape: (() => void) | undefined) {
  const ref = useRef(onEscape);
  ref.current = onEscape;
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !ref.current) return;
      e.stopPropagation();
      ref.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active]);
}

/**
 * Backdrop dismiss without a click handler in markup: the scrim is a pointer-only convenience
 * (presentation, aria-hidden). Keyboard users have Escape and the Close button.
 */
export function useBackdropDismiss(ref: RefObject<HTMLElement | null>, onDismiss: (() => void) | undefined, mounted: boolean) {
  const handler = useRef(onDismiss);
  handler.current = onDismiss;
  useEffect(() => {
    const el = ref.current;
    if (!mounted || !el) return;
    const onClick = (e: MouseEvent) => {
      if (e.target === el) handler.current?.();
    };
    el.addEventListener('click', onClick);
    return () => el.removeEventListener('click', onClick);
  }, [ref, mounted]);
}

/**
 * Closes a popover on a pointerdown outside `ref` or on Escape. With `returnFocus`, Escape also puts
 * focus back on that element (the trigger), so a keyboard user is not dropped on the body.
 */
export function useDismiss(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
  onClose: () => void,
  opts: { returnFocus?: RefObject<HTMLElement | null> } = {},
) {
  const close = useRef(onClose);
  close.current = onClose;
  const returnFocus = opts.returnFocus;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      close.current();
      returnFocus?.current?.focus();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, ref, returnFocus]);
}

/** Space kept between a popover bubble and the viewport edge. */
export const VIEWPORT_MARGIN = 12;

/**
 * Shifts an absolutely placed bubble sideways so it stays VIEWPORT_MARGIN inside the viewport. The
 * shift is written to --bubble-shift (CSS adds it to the bubble's own translate), so the bubble still
 * opens from its trigger and only slides along it. Measured once per opening, before paint.
 */
export function useKeepInViewport(ref: RefObject<HTMLElement | null>, mounted: boolean) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!mounted || !el) return;
    el.style.setProperty('--bubble-shift', '0px');
    const rect = el.getBoundingClientRect();
    const right = document.documentElement.clientWidth - VIEWPORT_MARGIN;
    let shift = 0;
    if (rect.left < VIEWPORT_MARGIN) shift = VIEWPORT_MARGIN - rect.left;
    else if (rect.right > right) shift = Math.max(VIEWPORT_MARGIN - rect.left, right - rect.right);
    if (shift !== 0) el.style.setProperty('--bubble-shift', `${Math.round(shift)}px`);
  }, [ref, mounted]);
}
