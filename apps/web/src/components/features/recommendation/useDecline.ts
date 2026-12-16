import { useCallback, useEffect } from 'react';
import type { Recommendation } from '../../../api/types';
import { useRejectRecommendation } from '../../../api/hooks';
import { errorMessage } from '../../../api/client';
import { useViewport } from '../../../app/useViewport';
import { useToast } from '../../ui/Toast';
import {
  UNDO_WINDOW_MS,
  clearDecline,
  getDeclineDeadline,
  isDeclineSent,
  scheduleDecline,
  undoDecline,
  usePendingDecline,
} from './declineStore';
import { betTitle } from './recFormat';

/**
 * The "Skipped. No bet placed." toast of each pick, by pick id. Module level (like the decline store),
 * so the toast can still be closed after the card that raised it has unmounted and mounted again.
 */
const skipToasts = new Map<string, number>();

/**
 * DON'T BET: hide now, Undo for 10 s, then send (with the optional reason). `decline` schedules the
 * skip first and only then calls `onScheduled` (the card's skip morph), so no animation can delay the
 * store. It does nothing (and returns false) while a skip for this pick already exists, so a second
 * tap can never move the deadline.
 *
 * The skip toast goes away as soon as its skip is no longer waiting: undone (from the row or the toast)
 * or sent. It never stays on screen offering an Undo that would do nothing.
 */
export function useDecline(rec: Recommendation) {
  const reject = useRejectRecommendation();
  const { toast, dismiss } = useToast();
  const pending = usePendingDecline(rec.id);
  const phone = useViewport() === 'phone';
  const title = betTitle(rec);
  const { mutateAsync } = reject;

  // Close the skip toast once nothing is waiting any more (row Undo, toast Undo, send, failure).
  const waiting = pending !== undefined && !pending.sent;
  useEffect(() => {
    if (waiting) return;
    const id = skipToasts.get(rec.id);
    if (id === undefined) return;
    skipToasts.delete(rec.id);
    dismiss(id);
  }, [waiting, rec.id, dismiss]);

  const decline = useCallback((onScheduled?: () => void): boolean => {
    // One skip per pick. A second tap (the card stays on screen until the morph swaps it) must never
    // start the window again: that would move the deadline and stretch the 10 s undo window.
    if (pending || getDeclineDeadline(rec.id) !== undefined) return false;
    scheduleDecline(rec.id, (id, reason, { keepalive }) => {
      mutateAsync({ id, body: reason ? { reason } : {}, keepalive }).catch((err: unknown) => {
        clearDecline(id);
        toast({
          tone: 'negative',
          statusLabel: 'Not skipped',
          title: 'We could not skip this pick',
          description: `${errorMessage(err)} The pick is back in your list.`,
        });
      });
    });
    onScheduled?.();
    // On phones the skipped row itself says it, counts down and has Undo and the reason chips. A toast there
    // would sit on top of those chips and the next card's decision bar.
    if (phone) return true;
    const id = rec.id;
    const toastId = toast({
      tone: 'neutral',
      statusLabel: 'Skipped',
      title: 'Skipped. No bet placed.',
      description: title,
      duration: UNDO_WINDOW_MS,
      // The store owns the window: the toast reads its deadline, so it can never offer Undo after the
      // skip was sent, and hovering it does not stretch the window.
      deadline: getDeclineDeadline(id),
      windowMs: UNDO_WINDOW_MS,
      action: {
        label: 'Undo',
        onClick: () => {
          // In time: undone. Already sent: say so. Nothing waiting and nothing sent (undone from the
          // row, or the skip failed and the pick is back): the toast just closes.
          if (undoDecline(id)) return;
          if (isDeclineSent(id)) toast({ tone: 'warning', title: 'Too late to undo', description: 'This pick was already skipped.' });
        },
      },
    });
    skipToasts.set(id, toastId);
    return true;
  }, [rec.id, pending, mutateAsync, toast, title, phone]);

  return { decline, pending, undo: () => undoDecline(rec.id) };
}

/** Test helper. */
export function resetSkipToasts(): void {
  skipToasts.clear();
}
