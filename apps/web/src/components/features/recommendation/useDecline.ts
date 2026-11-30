import { useCallback } from 'react';
import type { Recommendation } from '../../../api/types';
import { useRejectRecommendation } from '../../../api/hooks';
import { errorMessage } from '../../../api/client';
import { useToast } from '../../ui/Toast';
import { UNDO_WINDOW_MS, clearDecline, scheduleDecline, undoDecline, usePendingDecline } from './declineStore';
import { betTitle } from './recFormat';

/** DON'T BET: hide now, Undo for 10 s, then send (with the optional reason). */
export function useDecline(rec: Recommendation) {
  const reject = useRejectRecommendation();
  const { toast } = useToast();
  const pending = usePendingDecline(rec.id);
  const title = betTitle(rec);
  const { mutateAsync } = reject;

  const decline = useCallback(() => {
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
    toast({
      tone: 'neutral',
      statusLabel: 'Skipped',
      title: 'Skipped. No bet placed.',
      description: title,
      duration: UNDO_WINDOW_MS,
      action: {
        label: 'Undo',
        onClick: () => {
          if (!undoDecline(rec.id)) {
            toast({ tone: 'warning', title: 'Too late to undo', description: 'This pick was already skipped.' });
          }
        },
      },
    });
  }, [rec.id, mutateAsync, toast, title]);

  return { decline, pending, undo: () => undoDecline(rec.id) };
}
