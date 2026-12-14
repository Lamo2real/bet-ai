import { useEffect } from 'react';
import { getMotionPreference } from './preference';

let users = 0;
let frame = 0;
let lastX = 0;
let lastY = 0;
let lit: HTMLElement | null = null;

function clear() {
  if (lit) {
    lit.style.removeProperty('--lx');
    lit.style.removeProperty('--ly');
    lit.removeAttribute('data-rim-lit');
    lit = null;
  }
}

function update() {
  frame = 0;
  if (getMotionPreference() === 'reduced') {
    clear();
    return;
  }
  const hit = document.elementFromPoint(lastX, lastY);
  const surface = hit instanceof Element ? (hit.closest('.lg') as HTMLElement | null) : null;
  if (surface !== lit) clear();
  if (!surface) return;
  const r = surface.getBoundingClientRect();
  surface.style.setProperty('--lx', `${Math.round(lastX - r.left)}px`);
  surface.style.setProperty('--ly', `${Math.round(lastY - r.top)}px`);
  surface.setAttribute('data-rim-lit', '');
  lit = surface;
}

function onMove(e: PointerEvent) {
  if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
  lastX = e.clientX;
  lastY = e.clientY;
  if (!frame) frame = requestAnimationFrame(update);
}

function onLeave() {
  cancelAnimationFrame(frame);
  frame = 0;
  clear();
}

/** True on devices with a fine pointer that can hover (mouse, trackpad). */
export function hasFinePointer(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

/** Install the single document pointermove listener (reference counted). */
export function installPointerRim(): () => void {
  if (!hasFinePointer()) return () => undefined;
  users += 1;
  if (users === 1) {
    document.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
  }
  return () => {
    users -= 1;
    if (users === 0) {
      document.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      onLeave();
    }
  };
}

/**
 * Pointer-lit rim: one document pointermove listener, throttled to one rAF, on fine pointers only.
 * It writes --lx and --ly (px) only on the .lg surface under the pointer and clears them on leave.
 * glass.css draws a soft highlight at that point along the 1 px rim.
 */
export function usePointerRim(): void {
  useEffect(() => installPointerRim(), []);
}
