import { useCallback, useRef, type RefObject } from 'react';
import { getMotionPreference } from './preference';
import { DUR, EASE } from './tokens';

export interface FlipDelta {
  dx: number;
  dy: number;
  sx: number;
  sy: number;
}

interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** First minus Last, as the transform that puts the element back where it was. Pure. */
export function flipDelta(first: RectLike, last: RectLike): FlipDelta {
  return {
    dx: first.left - last.left,
    dy: first.top - last.top,
    sx: last.width > 0 ? first.width / last.width : 1,
    sy: last.height > 0 ? first.height / last.height : 1,
  };
}

export function isIdentity(d: FlipDelta): boolean {
  return Math.abs(d.dx) < 0.5 && Math.abs(d.dy) < 0.5 && Math.abs(d.sx - 1) < 0.005 && Math.abs(d.sy - 1) < 0.005;
}

export interface FlipOptions {
  duration?: number;
  easing?: string;
  /** Only translate (keep the size). Use for text, which must never scale. */
  translateOnly?: boolean;
}

/** Animate `el` from `first` to where it is now. Transform only, WAAPI, instant under reduced motion. */
export function playFlip(el: HTMLElement, first: RectLike, opts: FlipOptions = {}): Animation | null {
  if (getMotionPreference() === 'reduced' || typeof el.animate !== 'function') return null;
  const d = flipDelta(first, el.getBoundingClientRect());
  if (isIdentity(d)) return null;
  const scale = opts.translateOnly ? '' : ` scale(${d.sx}, ${d.sy})`;
  return el.animate([{ transform: `translate(${d.dx}px, ${d.dy}px)${scale}`, transformOrigin: '0 0' }, { transform: 'none', transformOrigin: '0 0' }], {
    duration: opts.duration ?? DUR.move,
    easing: opts.easing ?? EASE.standard,
  });
}

/**
 * FLIP for one element: call capture() before the DOM change (First), then play() after it (Last,
 * Invert, Play). Transform only, --ease-standard over --dur-move.
 */
export function useFlip<T extends HTMLElement>(ref: RefObject<T | null>, opts: FlipOptions = {}) {
  const first = useRef<DOMRect | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const capture = useCallback(() => {
    first.current = ref.current?.getBoundingClientRect() ?? null;
  }, [ref]);
  const play = useCallback(() => {
    const el = ref.current;
    const f = first.current;
    first.current = null;
    if (!el || !f) return null;
    return playFlip(el, f, optsRef.current);
  }, [ref]);
  return { capture, play };
}
