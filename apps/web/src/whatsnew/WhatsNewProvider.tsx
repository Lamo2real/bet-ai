import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { LiquidGlass } from '../components/glass/LiquidGlass';
import { Button } from '../components/ui/Button';
import { Portal, useBackdropDismiss, useEscapeWhile, useFocusTrap, useScrollLock } from '../components/ui/overlay';
import { usePresence } from '../lib/motion/usePresence';
import { useModalOverlayFlag } from '../lib/motion/useModalOverlayFlag';
import { DUR } from '../lib/motion/tokens';
import { formatDate } from '../lib/format';
import { NAV_ITEMS } from '../app/nav';
import { KIND_LABEL, RELEASES, showable, unseenReleases, type Change, type Release } from './releases';
import { addMarks, readMarks, readSeen, removeMark, useMarks, writeSeen } from './store';
import './whatsnew.css';

interface WhatsNewApi {
  /** Open the box with every release (the Help page). */
  openHistory: () => void;
  releases: readonly Release[];
}

/** Without a provider (a page rendered on its own, in a test) the list is there but opening does nothing. */
const Ctx = createContext<WhatsNewApi>({ releases: RELEASES, openHistory: () => undefined });

export function useWhatsNew(): WhatsNewApi {
  return useContext(Ctx);
}

interface Shown {
  releases: Release[];
  /** True when it opened by itself after an update (the wording says "since you last looked"). */
  fresh: boolean;
}

interface Tour {
  changes: Change[];
  index: number;
}

const FIND_TIMEOUT_MS = 4000;

/** Waits for the element with this anchor to exist on the page, then resolves it (or null). */
function waitForAnchor(anchor: string): Promise<HTMLElement | null> {
  const find = () => document.querySelector<HTMLElement>(`[data-whatsnew="${CSS.escape(anchor)}"]`);
  const now = find();
  if (now) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = (el: HTMLElement | null) => {
      observer.disconnect();
      window.clearTimeout(timer);
      resolve(el);
    };
    const observer = new MutationObserver(() => {
      const el = find();
      if (el) done(el);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const timer = window.setTimeout(() => done(find()), FIND_TIMEOUT_MS);
  });
}

/**
 * After an update, tells the person what changed, in plain words: a box that opens by itself with
 * what is new, what got better and what was removed. the "Go to ..." button walks them through the new things,
 * opening each page and lighting up the exact element. Anything new keeps a "New" mark until they use it.
 * First-ever visit shows nothing (there is no earlier version to compare with).
 */
export function WhatsNewProvider({ children, releases = RELEASES }: { children: ReactNode; releases?: readonly Release[] }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const [tour, setTour] = useState<Tour | null>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const marks = useMarks();

  // On load: the first ever visit is stored as "seen"; otherwise open the box for what is unseen.
  useEffect(() => {
    const latest = releases[0];
    if (!latest) return;
    const seen = readSeen();
    if (seen === null) {
      writeSeen(latest.id);
      return;
    }
    const unseen = unseenReleases(releases, seen);
    if (unseen.length > 0) setShown({ releases: unseen, fresh: true });
  }, [releases]);

  const markSeen = useCallback(
    (list: readonly Release[]) => {
      const latest = releases[0];
      if (latest) writeSeen(latest.id);
      addMarks(list.flatMap((r) => showable(r.changes).map((c) => c.anchor!)));
    },
    [releases],
  );

  const close = useCallback(() => {
    if (shown?.fresh) markSeen(shown.releases);
    setShown(null);
  }, [shown, markSeen]);

  const startTour = useCallback(() => {
    if (!shown) return;
    // Only an update that just arrived counts as seen: reading the history again keeps cleared marks cleared.
    if (shown.fresh) markSeen(shown.releases);
    const changes = shown.releases.flatMap((r) => showable(r.changes));
    setShown(null);
    if (changes.length > 0) setTour({ changes, index: 0 });
  }, [shown, markSeen]);

  // Keep "New" marks on every element that still has one, also after a page change or a re-render.
  useEffect(() => {
    const apply = () => {
      const current = new Set(readMarks());
      for (const el of document.querySelectorAll<HTMLElement>('[data-whatsnew]')) {
        if (current.has(el.dataset.whatsnew ?? '')) el.setAttribute('data-whatsnew-new', '');
        else el.removeAttribute('data-whatsnew-new');
      }
    };
    apply();
    // Nothing is marked (almost always): no observer, so a busy page pays nothing for this.
    if (marks.length === 0) return;
    let frame = 0;
    const later = () => {
      if (frame === 0) frame = requestAnimationFrame(() => ((frame = 0), apply()));
    };
    const observer = new MutationObserver(later);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [marks, location.pathname]);

  // Using a new thing (click, tap or keyboard focus) clears its mark.
  useEffect(() => {
    const clear = (e: Event) => {
      const target = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-whatsnew]') : null;
      if (target?.dataset.whatsnew) removeMark(target.dataset.whatsnew);
    };
    document.addEventListener('click', clear);
    document.addEventListener('focusin', clear);
    return () => {
      document.removeEventListener('click', clear);
      document.removeEventListener('focusin', clear);
    };
  }, []);

  const api = useMemo<WhatsNewApi>(
    () => ({ releases, openHistory: () => setShown({ releases: [...releases], fresh: false }) }),
    [releases],
  );

  return (
    <Ctx.Provider value={api}>
      {children}
      <WhatsNewDialog shown={shown} onClose={close} onShowMe={startTour} />
      <WhatsNewTour tour={tour} setTour={setTour} navigate={navigate} pathname={location.pathname} />
    </Ctx.Provider>
  );
}

function ChangeRow({ change }: { change: Change }) {
  return (
    <li className="wn-change" data-kind={change.kind}>
      <span className="wn-kind" data-kind={change.kind}>
        {KIND_LABEL[change.kind]}
      </span>
      <div className="wn-change__text">
        <p className="wn-change__title">{change.title}</p>
        <p className="wn-change__plain">{change.plain}</p>
      </div>
    </li>
  );
}

/** The walk-through button names where it goes: "Go to Settings", or "Show all 3" across pages. */
function showMeLabel(changes: Change[]): string | null {
  const [only] = changes;
  if (!only) return null;
  return changes.length === 1 ? `Go to ${pageName(only.path!)}` : `Show all ${changes.length}`;
}

function pageName(path: string): string {
  const item = NAV_ITEMS.find((i) => (i.to === '/' ? path === '/' : path === i.to || path.startsWith(`${i.to}/`)));
  return item?.label ?? 'the page';
}

function WhatsNewDialog({ shown, onClose, onShowMe }: { shown: Shown | null; onClose: () => void; onShowMe: () => void }) {
  const open = shown !== null;
  // Keep the last content while the box fades out.
  const last = useRef<Shown | null>(null);
  if (shown) last.current = shown;
  const view = shown ?? last.current;
  const titleId = useId();
  const descId = useId();
  const primaryRef = useRef<HTMLButtonElement>(null);
  // With no Show me button, focus starts on Close, not on the scrollable list (which would light up its ring on open).
  const closeRef = useRef<HTMLButtonElement>(null);
  const { mounted, state, ref } = usePresence<HTMLDivElement>(open, { exitMs: DUR.exit });
  const hasShowMe = view ? Boolean(showMeLabel(view.releases.flatMap((r) => showable(r.changes)))) : false;
  useFocusTrap(ref, mounted && state === 'open', { onEscape: onClose, initialFocus: hasShowMe ? primaryRef : closeRef });
  useScrollLock(mounted);
  useModalOverlayFlag(mounted);
  useEscapeWhile(mounted && state === 'entering', onClose);
  const backdropRef = useRef<HTMLDivElement>(null);
  useBackdropDismiss(backdropRef, onClose, mounted);

  if (!mounted || !view) return null;
  const toShow = view.releases.flatMap((r) => showable(r.changes));
  const showLabel = showMeLabel(toShow);
  const many = view.releases.length > 1;

  return (
    <Portal>
      <div ref={backdropRef} className="overlay-backdrop" data-state={state} role="presentation" aria-hidden="true" />
      <div className="dialog-wrap">
        <LiquidGlass
          ref={ref}
          variant="panel"
          tint="strong"
          settling={state !== 'open'}
          className="dialog wn-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={descId}
          aria-hidden={state === 'closing' ? true : undefined}
          inert={state === 'closing' ? true : undefined}
          data-state={state}
          tabIndex={-1}
        >
          <h2 id={titleId} className="dialog__title wn-title">
            What&apos;s new
          </h2>
          <p id={descId} className="dialog__desc">
            {view.fresh
              ? 'You are on the newest version. Here is what changed since you last looked.'
              : 'Everything that changed, newest first.'}
          </p>
          {/* A long list scrolls: keyboard users need to be able to focus it and scroll with the arrow keys. */}
          <div className="wn-scroll" role="region" aria-label="What changed" tabIndex={0}>
            {view.releases.map((r) => (
              <section key={r.id} className="wn-release" aria-label={r.title}>
                {many || !view.fresh ? (
                  <h3 className="wn-release__title">
                    <time dateTime={r.date}>{formatDate(r.date)}</time> {r.title}
                  </h3>
                ) : (
                  <h3 className="wn-release__title">{r.title}</h3>
                )}
                <ul className="wn-list">
                  {r.changes.map((c) => (
                    <ChangeRow key={c.id} change={c} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
          <div className="dialog__actions">
            <Button ref={closeRef} variant="secondary" onClick={onClose}>
              Close
            </Button>
            {showLabel ? (
              <Button ref={primaryRef} variant="primary" onClick={onShowMe}>
                {showLabel}
              </Button>
            ) : null}
          </div>
        </LiquidGlass>
      </div>
    </Portal>
  );
}

/** The small bar that walks the person through the new things, one page at a time. */
function WhatsNewTour({
  tour,
  setTour,
  navigate,
  pathname,
}: {
  tour: Tour | null;
  setTour: (t: Tour | null) => void;
  navigate: (to: string) => void;
  pathname: string;
}) {
  const change = tour ? tour.changes[tour.index] : undefined;
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    if (!change?.path || !change.anchor) return;
    let alive = true;
    let lit: HTMLElement | null = null;
    setMissing(false);
    if (pathname !== change.path) navigate(change.path);
    void waitForAnchor(change.anchor).then((el) => {
      if (!alive) return;
      if (!el) {
        setMissing(true);
        return;
      }
      lit = el;
      el.setAttribute('data-whatsnew-focus', '');
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    return () => {
      alive = false;
      lit?.removeAttribute('data-whatsnew-focus');
      for (const el of document.querySelectorAll('[data-whatsnew-focus]')) el.removeAttribute('data-whatsnew-focus');
    };
    // pathname is read once per step on purpose: navigating must not restart the step.
  }, [tour?.index, change?.anchor]);

  if (!tour || !change) return null;
  const last = tour.index === tour.changes.length - 1;
  const stop = () => {
    // The bar unmounts under the focus: send it back to the page so keyboard users keep their place.
    document.getElementById('main')?.focus({ preventScroll: true });
    setTour(null);
  };
  return (
    <Portal>
      <div className="wn-tour-region">
        <LiquidGlass
          variant="card"
          tint="strong"
          className="wn-tour"
          role="region"
          aria-label="What's new, walk through"
          onKeyDown={(e) => {
            if (e.key === 'Escape') stop();
          }}
        >
          <p className="wn-tour__count">
            {tour.index + 1} of {tour.changes.length}
          </p>
          <p className="wn-tour__title">
            <span className="wn-kind" data-kind={change.kind}>
              {KIND_LABEL[change.kind]}
            </span>{' '}
            {change.title}
          </p>
          <p className="wn-tour__plain" aria-live="polite">
            {missing ? 'We could not find it on this page. It may be hidden on a small screen.' : change.plain}
          </p>
          <div className="wn-tour__actions">
            <Button variant="secondary" size="sm" onClick={stop}>
              Stop
            </Button>
            <Button
              variant="primary"
              size="sm"
              autoFocus
              onClick={() => (last ? stop() : setTour({ ...tour, index: tour.index + 1 }))}
            >
              {last ? 'Done' : 'Next'}
            </Button>
          </div>
        </LiquidGlass>
      </div>
    </Portal>
  );
}
