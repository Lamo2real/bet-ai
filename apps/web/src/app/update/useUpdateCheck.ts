import { useCallback, useEffect, useRef, useState } from 'react';
import { UPDATE_CHECK_INTERVAL_MS, fetchDeployedBuildId } from './version';

export interface UpdateCheckOptions {
  /** Build id of the running code. */
  currentId: string;
  /** False in development: no polling at all. */
  enabled: boolean;
  intervalMs?: number;
  fetchBuildId?: () => Promise<string | null>;
}

export interface UpdateCheck {
  /** Id of a newer deployed build the person has not put off, or null. */
  newId: string | null;
  /** "Later": hide it for this new build. A later build (or the next full load) shows it again. */
  later: () => void;
}

/**
 * Polls /version.json while the tab is visible: every `intervalMs` and once each time the tab
 * becomes visible again. Stops while hidden. Errors are silent.
 */
export function useUpdateCheck({
  currentId,
  enabled,
  intervalMs = UPDATE_CHECK_INTERVAL_MS,
  fetchBuildId = fetchDeployedBuildId,
}: UpdateCheckOptions): UpdateCheck {
  const [latest, setLatest] = useState<string | null>(null);
  const [putOff, setPutOff] = useState<string | null>(null);
  const fetchRef = useRef(fetchBuildId);
  fetchRef.current = fetchBuildId;

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let busy = false;
    let timer: ReturnType<typeof setInterval> | undefined;

    const check = () => {
      if (busy) return;
      busy = true;
      fetchRef
        .current()
        .then((id) => {
          if (!alive || id === null) return;
          // Back on the running build (a rollback): nothing to offer.
          setLatest(id === currentId ? null : id);
        })
        .catch(() => undefined)
        .finally(() => {
          busy = false;
        });
    };
    const start = () => {
      clearInterval(timer);
      timer = setInterval(check, intervalMs);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        check();
        start();
      } else {
        clearInterval(timer);
        timer = undefined;
      }
    };

    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, currentId, intervalMs]);

  const later = useCallback(() => setPutOff(latest), [latest]);
  return { newId: latest !== null && latest !== putOff ? latest : null, later };
}

const MODAL_SELECTOR = '[aria-modal="true"], dialog[open]';

function modalOpen(): boolean {
  return document.querySelector(MODAL_SELECTOR) !== null;
}

/**
 * True while any modal (the ACCEPT BET sheet, a confirmation, the More sheet) is on screen.
 * Watches the DOM only while `watch` is true, so it costs nothing when there is no update.
 */
export function useModalOpen(watch: boolean): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!watch) {
      setOpen(false);
      return;
    }
    const update = () => setOpen(modalOpen());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-modal', 'open'],
    });
    return () => observer.disconnect();
  }, [watch]);
  return open;
}
