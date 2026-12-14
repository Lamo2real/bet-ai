import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

export type Overflow = 'none' | 'more' | 'end';

/**
 * Whether a horizontally scrolling box has more to the right. Drives the edge fade and the
 * "Scroll for more" hint, so a clipped column is never silent.
 */
export function useOverflowHint(ref: RefObject<HTMLElement | null>): Overflow {
  const [state, setState] = useState<Overflow>('none');
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => {
      const over = el.scrollWidth - el.clientWidth > 1;
      const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
      setState(!over ? 'none' : atEnd ? 'end' : 'more');
    };
    check();
    el.addEventListener('scroll', check, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener('scroll', check);
      ro?.disconnect();
    };
  }, [ref]);
  return state;
}

/**
 * The sideways scrolling box around a table. While the table is wider than the box, the box is a
 * named region in the Tab order, so a keyboard user can scroll it with the arrow keys (WCAG 2.1.1).
 */
export function TableScroll({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const overflow = useOverflowHint(ref);
  const scrolls = overflow !== 'none';
  return (
    <div
      ref={ref}
      className={className ? `f-table-wrap ${className}` : 'f-table-wrap'}
      data-overflow={scrolls ? overflow : undefined}
      tabIndex={scrolls ? 0 : undefined}
      role={scrolls ? 'region' : undefined}
      aria-label={scrolls ? `${label} (scrolls sideways)` : undefined}
    >
      {children}
    </div>
  );
}
