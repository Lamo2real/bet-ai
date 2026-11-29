import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Local draft for a control that saves itself after the user pauses.
 * - `change` updates the draft and (re)starts the timer.
 * - `flush` saves right away (on blur, Enter, or when the control unmounts).
 * - While the user is mid-edit, outside updates do not overwrite the draft.
 */
export function useDraft<T>(value: T, onCommit: (v: T) => void, delay = 700) {
  const [draft, setDraft] = useState<T>(value);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef({ draft, onCommit });
  latest.current = { draft, onCommit };

  useEffect(() => {
    if (!dirty.current) setDraft(value);
  }, [value]);

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    if (!dirty.current) return;
    dirty.current = false;
    latest.current.onCommit(latest.current.draft);
  }, []);

  const change = useCallback(
    (next: T) => {
      setDraft(next);
      latest.current.draft = next;
      dirty.current = true;
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, delay);
    },
    [delay, flush],
  );

  // Save what was typed if the control goes away (navigating to another topic).
  useEffect(() => flush, [flush]);

  return { draft, change, flush };
}
