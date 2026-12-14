import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useMotionPreference } from '../../lib/motion/preference';
import { DUR, EASE } from '../../lib/motion/tokens';

export interface SlidingIndicatorProps {
  /** The positioned track that holds the items (position: relative). */
  containerRef: RefObject<HTMLElement | null>;
  /** CSS selector for the selected item inside the container, e.g. '[aria-selected="true"]'. */
  selector: string;
  /** Changes whenever the selection changes (the selected value). */
  selectedKey: string;
  /** x: tabs, segments and the bottom bar. y: the sidebar list. */
  axis?: 'x' | 'y';
  /** Inset in px from each end of the selected item along the axis (tab underline uses 12). */
  inset?: number;
  className?: string;
}

interface Box {
  pos: number;
  size: number;
  cross: number;
  crossSize: number;
}

/**
 * One aria-hidden indicator per track that glides from the old item to the new one: WAAPI
 * translate plus scale on the axis over --dur-base, --ease-standard. Labels never move. It renders
 * nothing under reduced motion, so the per-item fill (the CSS fallback) swaps instantly instead.
 * While it is on screen the container carries data-indicator and hides the per-item fill.
 * Offsets are physical (offsetLeft / offsetTop): the app is left to right.
 */
export function SlidingIndicator({ containerRef, selector, selectedKey, axis = 'x', inset = 0, className }: SlidingIndicatorProps) {
  const motion = useMotionPreference();
  const ref = useRef<HTMLSpanElement>(null);
  const [box, setBox] = useState<Box | null>(null);
  const prev = useRef<Box | null>(null);
  const enabled = motion === 'full';
  // The indicator is a child of its container, and React attaches a parent's ref after its children's
  // layout effects. So on the first commit the container is not known yet: measure again once mounted.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!enabled || !container) return;
    const measure = () => {
      const el = container.querySelector<HTMLElement>(selector);
      if (!el) {
        setBox(null);
        return;
      }
      const next: Box =
        axis === 'x'
          ? { pos: el.offsetLeft + inset, size: Math.max(0, el.offsetWidth - 2 * inset), cross: el.offsetTop, crossSize: el.offsetHeight }
          : { pos: el.offsetTop + inset, size: Math.max(0, el.offsetHeight - 2 * inset), cross: el.offsetLeft, crossSize: el.offsetWidth };
      setBox((b) => (b && b.pos === next.pos && b.size === next.size && b.cross === next.cross && b.crossSize === next.crossSize ? b : next));
    };
    measure();
    container.setAttribute('data-indicator', '');
    if (typeof ResizeObserver === 'undefined') return () => container.removeAttribute('data-indicator');
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    return () => {
      ro.disconnect();
      container.removeAttribute('data-indicator');
    };
  }, [containerRef, selector, selectedKey, axis, inset, enabled, mounted]);

  // Glide from the previous box to this one. Transform only.
  useLayoutEffect(() => {
    const el = ref.current;
    const from = prev.current;
    prev.current = box;
    if (!el || !box || !from || typeof el.animate !== 'function') return;
    if (from.pos === box.pos && from.size === box.size) return;
    const d = from.pos - box.pos;
    const s = box.size > 0 ? from.size / box.size : 1;
    const start = axis === 'x' ? `translateX(${d}px) scaleX(${s})` : `translateY(${d}px) scaleY(${s})`;
    el.animate([{ transform: start }, { transform: 'none' }], { duration: DUR.base, easing: EASE.standard });
  }, [box, axis]);

  if (!enabled || !box) return null;
  const style =
    axis === 'x'
      ? { left: 0, top: box.cross, width: box.size, height: box.crossSize, translate: `${box.pos}px 0` }
      : { left: box.cross, top: 0, width: box.crossSize, height: box.size, translate: `0 ${box.pos}px` };
  return <span ref={ref} aria-hidden="true" className={['sliding-indicator', `sliding-indicator--${axis}`, className ?? ''].join(' ')} style={style} />;
}
