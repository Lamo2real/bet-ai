import { useEffect, useLayoutEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { resetDeclines } from '../components/features/recommendation/declineStore';
import { resetOpenSheets } from '../components/features/recommendation/openSheets';
import { resetSkipToasts } from '../components/features/recommendation/useDecline';
import { useToast } from '../components/ui/Toast';

/**
 * Forgets the previous person when the session ends (Sign out, expired or given up): server data, skips
 * still in their undo window (discarded, so they can never go out as the next person), open sheets and
 * messages. Does nothing on a page that was never signed in.
 */
export function SessionCleanup() {
  const { status } = useAuth();
  const queryClient = useQueryClient();
  const { dismissAll } = useToast();
  const wasSignedIn = useRef(false);
  const ended = useRef(false);

  useEffect(() => {
    if (status === 'signedIn') {
      wasSignedIn.current = true;
      return;
    }
    if (status !== 'signedOut' || !wasSignedIn.current) return;
    wasSignedIn.current = false;
    ended.current = true;
    resetDeclines();
    resetOpenSheets();
    resetSkipToasts();
    dismissAll();
    queryClient.clear();
  }, [status, queryClient, dismissAll]);

  // A change that was still on its way at sign-out may have written old data back since. Drop whatever
  // holds data before the next person's pages read it (their own queries have none yet).
  useLayoutEffect(() => {
    if (status !== 'signedIn' || !ended.current) return;
    ended.current = false;
    queryClient.removeQueries({ predicate: (q) => q.state.data !== undefined });
  }, [status, queryClient]);

  return null;
}
