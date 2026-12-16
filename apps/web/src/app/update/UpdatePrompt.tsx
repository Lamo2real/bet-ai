import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newId]);
  return release;
}

/** Where the card sits: at the bottom (the usual place) or, on phones while a skip is pending, at the top. */
export type UpdatePlace = 'top' | 'bottom';

/** Widest phone layout (the bottom bar is shown below 768 px, see update.css). */
const PHONE_MAX_WIDTH = 767.98;

/** Marks a skipped row whose Undo window is still open (RecommendationCard SkippedRow). */
export const SKIP_PENDING_SELECTOR = '[data-skip-pending]';

/** What the card must never cover in such a row: Undo, the reason chips and Send now (all buttons). */
const SKIP_TARGET_SELECTOR = `${SKIP_PENDING_SELECTOR} button`;

/** Extra room kept between the card and a target, so they never touch. */
const PLACE_GAP = 8;

/** A vertical span of the window, in px from its top. */
export interface Band {
  top: number;
  bottom: number;
}

type Rect = Pick<DOMRect, 'top' | 'bottom' | 'height'>;

/**
 * Picks the place where the card covers none of the targets (Undo, reason chips, Send now) of the
 * skipped rows that can still be undone. `bands` are the spans the card takes at each place, measured
 * from the real layout (bottom bar, sticky decide bar, safe areas). Only targets on screen count. The
 * bottom is kept when it covers nothing; otherwise the top, when it covers fewer targets.
 */
export function placeAwayFrom(targets: readonly Rect[], bands: Record<UpdatePlace, Band>, viewportHeight: number): UpdatePlace {
  const visible = targets.filter((r) => r.height > 0 && r.bottom > 0 && r.top < viewportHeight);
  const covered = (band: Band) =>
    visible.filter((r) => r.top < band.bottom + PLACE_GAP && band.top - PLACE_GAP < r.bottom).length;
  const atBottom = covered(bands.bottom);
  if (atBottom === 0) return 'bottom';
  return covered(bands.top) < atBottom ? 'top' : 'bottom';
}

/**
 * While a skip is pending on a phone, keeps the card where it covers none of the skipped row's
 * targets (measured again on scroll, resize and when the row changes size, for example when Send now
 * appears). Elsewhere, and when no skip is pending, it is 'bottom'.
 */
function useSkipPlace(
  active: boolean,
  watchKey: unknown,
  card: RefObject<HTMLElement | null>,
  edges: RefObject<Record<UpdatePlace, HTMLElement | null>>,
): UpdatePlace {
  const [place, setPlace] = useState<UpdatePlace>('bottom');
  useLayoutEffect(() => {
    if (!active) {
      setPlace('bottom');
      return;
    }
    let frame = 0;
    const measure = () => {
      frame = 0;
      const el = card.current;
      const top = edges.current.top;
      const bottom = edges.current.bottom;
      if (window.innerWidth > PHONE_MAX_WIDTH || !el || !top || !bottom) {
        setPlace('bottom');
        return;
      }
      // The card is the same size at both places; the edges are zero-size markers at the inner edge
      // of each place (update.css), so the bands do not depend on where the card is now.
      const height = el.getBoundingClientRect().height;
      const bottomEdge = bottom.getBoundingClientRect().top;
      const topEdge = top.getBoundingClientRect().top;
      const bands = {
        bottom: { top: bottomEdge - height, bottom: bottomEdge },
        top: { top: topEdge, bottom: topEdge + height },
      };
      const targets = [...document.querySelectorAll(SKIP_TARGET_SELECTOR)].map((t) => t.getBoundingClientRect());
      setPlace(placeAwayFrom(targets, bands, window.innerHeight));
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    for (const row of document.querySelectorAll(SKIP_PENDING_SELECTOR)) observer?.observe(row);
    if (card.current) observer?.observe(card.current);
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    window.addEventListener('resize', schedule);
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
    };
  }, [active, watchKey, card, edges]);
  return place;
}

/**
 * "A new version is ready" with Update now and Later, shown when a new build was deployed while
 * the app is open. Non-modal: it never takes focus from what the person is doing. It waits while
 * any modal is open (the ACCEPT BET sheet, a confirmation, the More sheet). While a change is still
 * being saved (an accept, a settings save) or a DON'T BET is still in its undo window, it stays on
 * screen (no flashing, no new announcement) but Update now waits, so a reload can never cut one
 * off or take away Undo. While a DON'T BET can still be undone it also shrinks to one line (title and
 * the waiting Update now) and, on phones, moves to the end of the window where it covers none of the
 * skipped row's buttons (Undo, the reason chips, Send now). Escape inside it means Later.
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
  const busy = saving || skipPending;
  const queryClient = useQueryClient();
  const ref = useRef<HTMLElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descId = useId();
  const visible = newId !== null && !modalOpen;
  const edges = useRef<Record<UpdatePlace, HTMLElement | null>>({ top: null, bottom: null });
  const place = useSkipPlace(visible && skipPending, declines, ref, edges);
  // The same entrance as every dialog and popover (8 px rise, --dur-base), and an exit at 60 percent of
  // it (140 ms) through usePresence. Focus goes back at the start of the exit (onLater), not after it.
  const presence = usePresence<HTMLElement>(visible, { exitMs: DUR.exit });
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
        {/* Zero-size markers of where the card's inner edge is at each place (see useSkipPlace). */}
        <span
          className="update-region__edge"
          data-edge="top"
          aria-hidden="true"
          ref={(el) => {
            edges.current.top = el;
          }}
        />
        <span
          className="update-region__edge"
          data-edge="bottom"
          aria-hidden="true"
          ref={(el) => {
            edges.current.bottom = el;
          }}
        />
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
