import { useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { Recommendation } from '../../../api/types';
import type { PendingDecline } from './declineStore';
import { morphPicks } from './listMorph';
import { useDecline } from './useDecline';

/** The list (or the detail page) the card sits in: the scope of the skip morph. */
function morphScope(wrap: HTMLElement | null): ParentNode | null {
  return wrap?.closest('.picks-list') ?? wrap?.parentElement ?? null;
}

export interface SkipMorph {
  /** Show the skipped row (with this skip) instead of the card. */
  skippedRow: PendingDecline | undefined;
  /** A skip exists: the card is leaving, so neither decision can be taken again. */
  leaving: boolean;
  onDecline: () => void;
  onUndo: () => void;
}

/**
 * DON'T BET and Undo, with the card-to-row morph. The store is updated first, always (useDecline), and
 * only then the morph runs, so no animation can delay a skip or push an undo past its window. The
 * skipped row shows once the morph has swapped it in; during an undo it stays until the morph is over.
 */
export function useSkipMorph(wrapRef: RefObject<HTMLElement | null>, rec: Recommendation): SkipMorph {
  const { decline, pending, undo } = useDecline(rec);
  const [showSkipped, setShowSkipped] = useState(() => Boolean(pending));
  const undoing = useRef(false);
  const lastPending = useRef<PendingDecline | undefined>(pending);
  if (pending) lastPending.current = pending;
  if (!pending && showSkipped && !undoing.current) setShowSkipped(false);
  const rowPending = pending ?? (undoing.current ? lastPending.current : undefined);

  const run = (show: boolean, done?: () => void) => {
    const wrap = wrapRef.current;
    wrap?.setAttribute('data-morphing', '');
    void morphPicks(morphScope(wrap), () => flushSync(() => setShowSkipped(show))).finally(() => {
      done?.();
      wrap?.removeAttribute('data-morphing');
    });
  };

  const onDecline = () => {
    decline(() => run(true));
  };

  const onUndo = () => {
    // The store first, at once: the morph can never push an undo past the end of the window.
    if (!undo()) return;
    undoing.current = true;
    run(false, () => {
      undoing.current = false;
    });
  };

  return {
    skippedRow: showSkipped ? rowPending : undefined,
    leaving: pending !== undefined,
    onDecline,
    onUndo,
  };
}
