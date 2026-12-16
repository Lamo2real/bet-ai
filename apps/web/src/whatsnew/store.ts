import { useSyncExternalStore } from 'react';

/** Newest release id the person has seen (a plain string). Stays on this device. */
export const SEEN_KEY = 'bet-ai:whatsnew-seen';
/** Anchors still marked "New" on screen: a JSON array of strings. Removed when the person uses them. */
export const MARKS_KEY = 'bet-ai:whatsnew-marks';

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the notes simply show again next time.
  }
}

export function readSeen(): string | null {
  return read(SEEN_KEY);
}

export function writeSeen(id: string) {
  write(SEEN_KEY, id);
}

function parseMarks(text: string | null): string[] {
  if (!text) return [];
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

let cachedText: string | null | undefined;
let cachedMarks: string[] = [];

/** Stable array while the stored text is the same (useSyncExternalStore needs that). */
export function readMarks(): string[] {
  const text = read(MARKS_KEY);
  if (text !== cachedText) {
    cachedText = text;
    cachedMarks = parseMarks(text);
  }
  return cachedMarks;
}

export function addMarks(anchors: readonly string[]) {
  const next = [...new Set([...readMarks(), ...anchors])];
  write(MARKS_KEY, JSON.stringify(next));
  emit();
}

export function removeMark(anchor: string) {
  const current = readMarks();
  if (!current.includes(anchor)) return;
  write(MARKS_KEY, JSON.stringify(current.filter((a) => a !== anchor)));
  emit();
}

export function clearMarks() {
  write(MARKS_KEY, '[]');
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function useMarks(): string[] {
  return useSyncExternalStore(subscribe, readMarks, () => []);
}
