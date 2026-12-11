import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { Button } from '../../components/ui/Button';
import { Portal } from '../../components/ui/overlay';
import { hasUnsentDeclines, usePendingDeclines } from '../../components/features/recommendation/declineStore';
import { useModalOpen, useUpdateCheck } from './useUpdateCheck';
import { BUILD_ID, UPDATE_CHECK_ENABLED } from './version';
import './update.css';

export interface UpdatePromptProps {
  currentId?: string;
  enabled?: boolean;
  intervalMs?: number;
  fetchBuildId?: () => Promise<string | null>;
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
    // The rise-in animation starts 12 px lower: measure again once it ends.
    el.addEventListener('animationend', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      el.removeEventListener('animationend', measure);
      root.style.removeProperty(UPDATE_LIFT_VAR);
    };
  }, [ref, active]);
}

/** Where the card sits: at the bottom (the usual place) or, on phones while a skip is pending, at the top. */
export type UpdatePlace = 'top' | 'bottom';

/** Widest phone layout (the bottom bar is shown below 768 px, see update.css). */
const PHONE_MAX_WIDTH = 767.98;

/** Marks a skipped row whose Undo window is still open (RecommendationCard SkippedRow). */
export const SKIP_PENDING_SELECTOR = '[data-skip-pending]';

/**
 * Picks the end of the window away from the skipped rows that can still be undone, so the card never
 * covers their Undo or their reason chips. Only the visible part of each row counts: a row in the
 * lower half of the window sends the card to the top, otherwise it stays at the bottom.
 */
export function placeAwayFrom(rows: readonly Pick<DOMRect, 'top' | 'bottom' | 'height'>[], viewportHeight: number): UpdatePlace {
  const visible = rows.filter((r) => r.height > 0 && r.bottom > 0 && r.top < viewportHeight);
  if (visible.length === 0) return 'bottom';
  const top = Math.max(0, Math.min(...visible.map((r) => r.top)));
  const bottom = Math.min(viewportHeight, Math.max(...visible.map((r) => r.bottom)));
  return (top + bottom) / 2 > viewportHeight / 2 ? 'top' : 'bottom';
}

/**
 * While a skip is pending on a phone, keeps the card at the end of the window away from the skipped
 * row (measured again on scroll and resize). Elsewhere, and when no skip is pending, it is 'bottom'.
 */
function useSkipPlace(active: boolean, watchKey: unknown): UpdatePlace {
  const [place, setPlace] = useState<UpdatePlace>('bottom');
  useLayoutEffect(() => {
    if (!active) {
      setPlace('bottom');
      return;
    }
    let frame = 0;
    const measure = () => {
      frame = 0;
      if (window.innerWidth > PHONE_MAX_WIDTH) {
        setPlace('bottom');
        return;
      }
      const rows = [...document.querySelectorAll(SKIP_PENDING_SELECTOR)].map((el) => el.getBoundingClientRect());
      setPlace(placeAwayFrom(rows, window.innerHeight));
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    window.addEventListener('resize', schedule);
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
    };
  }, [active, watchKey]);
  return place;
}

/**
 * "A new version is ready" with Update now and Later, shown when a new build was deployed while
 * the app is open. Non-modal: it never takes focus from what the person is doing. It waits while
 * any modal is open (the ACCEPT BET sheet, a confirmation, the More sheet). While a change is still
 * being saved (an accept, a settings save) or a DON'T BET is still in its undo window, it stays on
 * screen (no flashing, no new announcement) but Update now waits, so a reload can never cut one
 * off or take away Undo. While a DON'T BET can still be undone it also shrinks to one line (title and
 * the waiting Update now) and, on phones, moves to the end of the window away from the skipped row,
 * so it never covers that row's Undo or reason chips. Escape inside it means Later.
 */
export function UpdatePrompt({
  currentId = BUILD_ID,
  enabled = UPDATE_CHECK_ENABLED,
  intervalMs,
  fetchBuildId,
  onReload = reloadPage,
}: UpdatePromptProps) {
  const { newId, later } = useUpdateCheck({ currentId, enabled, intervalMs, fetchBuildId });
  const modalOpen = useModalOpen(newId !== null);
  const saving = useIsMutating() > 0;
  const declines = usePendingDeclines();
  const skipPending = [...declines.values()].some((d) => !d.sent);
  const busy = saving || skipPending;
  const queryClient = useQueryClient();
  const ref = useRef<HTMLElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descId = useId();
  const visible = newId !== null && !modalOpen;
  const place = useSkipPlace(visible && skipPending, declines);
  // At the top it takes no room at the bottom, so toasts keep their usual place.
  useToastLift(ref, visible && place === 'bottom');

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
      <div className="update-region" aria-live="polite" data-place={place}>
        {visible ? (
          <LiquidGlass
            ref={ref}
            variant="card"
            tint="strong"
            className="update-prompt"
            role="dialog"
            aria-modal="false"
            aria-labelledby={titleId}
            aria-describedby={descId}
            data-build={newId}
            data-compact={skipPending ? '' : undefined}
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
                Update now to start using it. The page reloads, which takes a moment.
              </p>
            </div>
            <div className="update-prompt__actions">
              <Button variant="secondary" className="update-prompt__later" onClick={onLater}>
                Later
              </Button>
              {/* Busy: same name, a spinner and aria-busy, clicks wait. It never disappears under the person. */}
              <Button variant="primary" onClick={onUpdate} loading={busy}>
                Update now
              </Button>
            </div>
          </LiquidGlass>
        ) : null}
      </div>
    </Portal>
  );
}
