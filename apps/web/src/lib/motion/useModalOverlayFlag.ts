import { useLayoutEffect } from 'react';

/**
 * True while a modal overlay (a sheet or a confirm dialog) is on screen, from the commit that mounts it
 * until it unmounts. In-view glass (the one hero card) stops refracting meanwhile: under the scrim and
 * its blur the bend cannot be seen, but it made every frame of the accept sheet's entrance and the
 * first 400 ms after it settled cost 33 to 50 ms at 4x CPU throttle. Reference counted, so a dialog
 * over a sheet keeps it set.
 */
let open = 0;
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((l) => l());
}

export function isModalOverlayOpen(): boolean {
  return open > 0;
}

export function subscribeModalOverlay(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Mark one modal overlay as open. Returns the release function. */
export function holdModalOverlay(): () => void {
  open += 1;
  if (open === 1) notify();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    open -= 1;
    if (open === 0) notify();
  };
}

/** Holds the flag while `active` (pass the overlay's `mounted`). Set before the first paint. */
export function useModalOverlayFlag(active: boolean): void {
  useLayoutEffect(() => (active ? holdModalOverlay() : undefined), [active]);
}
