import { useCallback } from 'react';
import type { Recommendation } from '../../../api/types';
import { useRejectRecommendation } from '../../../api/hooks';
import { errorMessage } from '../../../api/client';
import { useViewport } from '../../../app/useViewport';
import { useToast } from '../../ui/Toast';
import { UNDO_WINDOW_MS, clearDecline, getDeclineDeadline, scheduleDecline, undoDecline, usePendingDecline } from './declineStore';
import { betTitle } from './recFormat';

/**
 * DON'T BET: hide now, Undo for 10 s, then send (with the optional reason). `decline` schedules the
 * skip first and only then calls `onScheduled` (the card's skip morph), so no animation can delay the
 * store. It does nothing (and returns false) while a skip for this pick already exists, so a second
 * tap can never move the deadline.
 */
export function useDecline(rec: Recommendation) {
  const reject = useRejectRecommendation();
  const { toast } = useToast();
  const pending = usePendingDecline(rec.id);
  const phone = useViewport() === 'phone';
  const title = betTitle(rec);
  const { mutateAsync } = reject;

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
    toast({
      tone: 'neutral',
      statusLabel: 'Skipped',
      title: 'Skipped. No bet placed.',
      description: title,
      duration: UNDO_WINDOW_MS,
      // The store owns the window: the toast reads its deadline, so it can never offer Undo after the
      // skip was sent, and hovering it does not stretch the window.
      deadline: getDeclineDeadline(rec.id),
      windowMs: UNDO_WINDOW_MS,
      action: {
        label: 'Undo',
        onClick: () => {
          if (!undoDecline(rec.id)) {
            toast({ tone: 'warning', title: 'Too late to undo', description: 'This pick was already skipped.' });
          }
        },
      },
    });
    return true;
  }, [rec.id, pending, mutateAsync, toast, title, phone]);

  return { decline, pending, undo: () => undoDecline(rec.id) };
}
