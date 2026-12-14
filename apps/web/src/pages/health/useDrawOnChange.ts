import { useEffect, useMemo } from 'react';

/** The last status each chip showed in this tab. */
const lastShown = new Map<string, string>();

/** Test helper. */
export function resetDrawn(): void {
  lastShown.clear();
}

/**
 * True when a status icon should draw itself: the first time this key is shown in the session, and
 * again when its status changes. A refetch with the same status (every 30 seconds) never redraws.
 */
export function useDrawOnChange(key: string, status: string): boolean {
  const draw = useMemo(() => lastShown.get(key) !== status, [key, status]);
  useEffect(() => {
    lastShown.set(key, status);
  }, [key, status]);
  return draw;
}
