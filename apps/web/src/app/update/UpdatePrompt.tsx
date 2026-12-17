import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { Button } from '../../components/ui/Button';
import { Portal } from '../../components/ui/overlay';
import { hasUnsentDeclines, usePendingDeclines } from '../../components/features/recommendation/declineStore';
import { useModalOpen, useUpdateCheck } from './useUpdateCheck';
import { RELEASES } from '../../whatsnew/releases';
import { BUILD_ID, UPDATE_CHECK_ENABLED, fetchDeployedRelease, type ReleaseHeadline } from './version';
import { usePresence } from '../../lib/motion/usePresence';
import { DUR } from '../../lib/motion/tokens';
import './update.css';

export interface UpdatePromptProps {
  currentId?: string;
  enabled?: boolean;
  intervalMs?: number;
  fetchBuildId?: () => Promise<string | null>;
  /** What is new in the deployed build, for the card's second line. Failing or null: the plain wording. */
  fetchRelease?: () => Promise<ReleaseHeadline | null>;
  /** Loads the new version. Defaults to a full page reload (index.html is served no-cache). */
  onReload?: () => void;
}

function reloadPage() {
  window.location.reload();
}

/** CSS variable on <html>: how far the card reaches up from the bottom of the window. Toasts sit above it. */
export const UPDATE_LIFT_VAR = '--update-lift';

/**
 * Tells the toast region (components/ui/ui.css) how much room the card takes at the bottom of the
 * window, so a toast ("Saved", Undo) is stacked above the card and never covers its buttons.
 */
function useToastLift(ref: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    const root = document.documentElement;
    const el = ref.current;
    if (!active || !el) {
      root.style.removeProperty(UPDATE_LIFT_VAR);
      return;
    }
    const measure = () => {
      const lift = Math.max(0, Math.ceil(window.innerHeight - el.getBoundingClientRect().top));
      root.style.setProperty(UPDATE_LIFT_VAR, `${lift}px`);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    window.addEventListener('resize', measure);
    // The entrance starts 8 px lower: measure again once it ends.
    el.addEventListener('animationend', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      el.removeEventListener('animationend', measure);
      root.style.removeProperty(UPDATE_LIFT_VAR);
    };
  }, [ref, active]);
}

/** Loads the headline once per new build. Null while loading or when there is none. */
function useReleaseHeadline(newId: string | null, fetchRelease: () => Promise<ReleaseHeadline | null>): ReleaseHeadline | null {
  const [release, setRelease] = useState<ReleaseHeadline | null>(null);
  useEffect(() => {
    setRelease(null);
    if (newId === null) return;
    let alive = true;
    fetchRelease()
      .then((r) => alive && setRelease(r))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // fetchRelease is a stable default or a test stub: only a new build asks again.
  }, [newId]);
  return release;
}

/**
 * "A new version is ready" with Update now and Later, shown when a new build was deployed while
 * the app is open. Non-modal: it never takes focus from what the person is doing. It waits while
 * any modal is open (the ACCEPT BET sheet, a confirmation, the More sheet) and while a DON'T BET is
 * still in its undo window (10 s), so it never covers Undo or the reason buttons. While a change is
 * still being saved (an accept, a settings save) it stays on screen (no flashing, no new announcement)
 * but Update now waits, so a reload can never cut one off. Escape inside it means Later.
 */
export function UpdatePrompt({
  currentId = BUILD_ID,
  enabled = UPDATE_CHECK_ENABLED,
  intervalMs,
  fetchBuildId,
  fetchRelease = fetchDeployedRelease,
  onReload = reloadPage,
}: UpdatePromptProps) {
  const { newId, later } = useUpdateCheck({ currentId, enabled, intervalMs, fetchBuildId });
  const release = useReleaseHeadline(newId, fetchRelease);
  const modalOpen = useModalOpen(newId !== null);
  const saving = useIsMutating() > 0;
  const declines = usePendingDeclines();
  const skipPending = [...declines.values()].some((d) => !d.sent);
  const queryClient = useQueryClient();
  const ref = useRef<HTMLElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descId = useId();
  // A pending skip counts as an open modal: its Undo and reason buttons come first.
  const visible = newId !== null && !modalOpen && !skipPending;
  // The same entrance as every dialog and popover (8 px rise, --dur-base), and an exit at 60 percent of
  // it (140 ms) through usePresence. Focus goes back at the start of the exit (onLater), not after it.
  const presence = usePresence<HTMLElement>(visible, { exitMs: DUR.exit });
  useToastLift(ref, visible);

  const giveFocusBack = () => {
    if (!ref.current?.contains(document.activeElement)) return;
    const target = returnTo.current && document.contains(returnTo.current) ? returnTo.current : document.getElementById('main');
    // Never scroll: that element may be far up the page, and the person keeps their place.
    target?.focus({ preventScroll: true });
  };

  const onLater = () => {
    giveFocusBack();
    later();
  };

  const onUpdate = () => {
    // Checked again at the click: never reload over a request that is still on its way,
    // or over a skip that can still be undone.
    if (queryClient.isMutating() > 0 || hasUnsentDeclines()) return;
    onReload();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onLater();
    }
  };

  return (
    <Portal>
      <div className="update-region" aria-live="polite">
        {presence.mounted ? (
          <LiquidGlass
            ref={(node: HTMLElement | null) => {
              ref.current = node;
              presence.ref.current = node;
            }}
            data-state={presence.state}
            variant="card"
            tint="strong"
            className="update-prompt"
            role="dialog"
            aria-modal="false"
            aria-labelledby={titleId}
            aria-describedby={descId}
            data-build={newId}
            onKeyDown={onKeyDown}
            onFocus={(e) => {
              const from = e.relatedTarget;
              if (from instanceof HTMLElement && !ref.current?.contains(from)) returnTo.current = from;
            }}
          >
            <span className="update-prompt__icon" aria-hidden="true">
              <RefreshCw />
            </span>
            <div className="update-prompt__body">
              <p id={titleId} className="update-prompt__title">
                A new version is ready
              </p>
              <p id={descId} className="update-prompt__desc">
                {release && release.id !== RELEASES[0]?.id
                  ? `New: ${release.title}. After you update, we show you what changed.`
                  : 'Update now to start using it. The page reloads, which takes a moment.'}
              </p>
            </div>
            <div className="update-prompt__actions">
              <Button variant="secondary" className="update-prompt__later" onClick={onLater}>
                Later
              </Button>
              {/* Busy: same name, a spinner and aria-busy, clicks wait. It never disappears under the person. */}
              <Button variant="primary" onClick={onUpdate} loading={saving}>
                Update now
              </Button>
            </div>
          </LiquidGlass>
        ) : null}
      </div>
    </Portal>
  );
}
