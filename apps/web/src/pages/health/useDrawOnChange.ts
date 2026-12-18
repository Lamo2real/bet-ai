import { useEffect, useMemo } from 'react';
import { markSeen, seenValue } from '../../lib/motion/sessionSeen';

/**
 * True when a status icon should draw itself: the first time this key is shown in the session, and
 * again when its status changes. A refetch with the same status (every 30 seconds) never redraws.
 */
export function useDrawOnChange(key: string, status: string): boolean {
  const id = `draw:${key}`;
  const draw = useMemo(() => seenValue(id) !== status, [id, status]);
  useEffect(() => markSeen(id, status), [id, status]);
  return draw;
}
