import { useEffect, useMemo, useState } from 'react';

/**
 * What the first-view animations already played in this tab. One registry for every "only the first
 * time" entrance (bet rows, role changes, Home picks, status glyphs, draw-ins), so a revisit or a
 * refetch never replays one. Keys carry a namespace prefix ("live-row:..."). A value lets a caller
 * replay on change (a status glyph redraws when its status differs).
 */
const registry = new Map<string, string>();

export function seenValue(key: string): string | undefined {
  return registry.get(key);
}

export function hasSeen(key: string): boolean {
  return registry.has(key);
}

export function markSeen(key: string, value = ''): void {
  registry.set(key, value);
}

/** Clears the registry. The unit test setup calls it after every test. */
export function resetSessionSeen(): void {
  registry.clear();
}

/** True on the first mount of `key` in this tab, false on every later mount. */
export function useSeenOnce(key: string): boolean {
  const [first] = useState(() => !registry.has(key));
  useEffect(() => markSeen(key), [key]);
  return first;
}

/**
 * Keys that appear for the first time in this tab. The first data arrival counts as new (one staggered
 * entrance); a refetch only marks keys that were not there before, and a revisit marks none.
 */
export function useNewKeys(keys: readonly string[]): ReadonlySet<string> {
  const joined = keys.join('\n');
  const fresh = useMemo(() => new Set(joined.split('\n').filter((k) => k !== '' && !registry.has(k))), [joined]);
  useEffect(() => {
    for (const k of joined.split('\n')) if (k) markSeen(k);
  }, [joined]);
  return fresh;
}
