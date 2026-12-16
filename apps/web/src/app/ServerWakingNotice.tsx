import { useEffect } from 'react';
import { useServerWaking, WAKING_DESCRIPTION, WAKING_TITLE } from '../api/waking';
import { useToast } from '../components/ui/Toast';

/**
 * A calm message while the app waits for the server to wake up (AWS dev pauses its database when
 * nobody uses it). It uses the normal message area, stays while any page waits and goes away by
 * itself when the answers come. The pages keep showing their loading placeholders meanwhile.
 */
export function ServerWakingNotice() {
  const waking = useServerWaking();
  const { toast, dismiss } = useToast();
  useEffect(() => {
    if (!waking) return undefined;
    const id = toast({ title: WAKING_TITLE, description: WAKING_DESCRIPTION, tone: 'expected', statusLabel: 'Waiting', duration: 0 });
    return () => dismiss(id);
  }, [waking, toast, dismiss]);
  return null;
}
