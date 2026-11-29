import { useSyncExternalStore } from 'react';
import { useSettings } from '../../../api/hooks';
import { DEFAULT_TIME_ZONE } from '../../../lib/format';

// ---------------------------------------------------------------------------
// One shared clock for every countdown on screen (one timer, not one per card).
// ---------------------------------------------------------------------------

const TICK_MS = 1000;
let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

function subscribe(cb: () => void) {
  listeners.add(cb);
  if (!timer) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      listeners.forEach((l) => l());
    }, TICK_MS);
  }
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/** Current time, refreshed every second while something is listening. */
export function useNow(): Date {
  const t = useSyncExternalStore(
    subscribe,
    () => now,
    () => now,
  );
  return new Date(t);
}

/** The user's time zone from Settings, or Europe/Stockholm while loading. */
export function useTimeZone(): string {
  const { data } = useSettings();
  return data?.appearance.timeZone || DEFAULT_TIME_ZONE;
}

/** Random UUID v4. Falls back to getRandomValues where randomUUID is missing (plain http on a LAN IP). */
export function newIdempotencyKey(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
