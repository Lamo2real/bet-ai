import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Link, useLocation, useMatches } from 'react-router-dom';
import { Bell, OctagonX } from 'lucide-react';
import { CustomPictureNotice } from '../components/background/CustomPictureNotice';
import { LiquidGlass } from '../components/glass/LiquidGlass';
import { Tooltip } from '../components/ui/Tooltip';
import { useDismiss } from '../components/ui/overlay';
import { Badge } from '../components/ui/Badge';
import { Chip } from '../components/ui/Chip';
import { Skeleton } from '../components/ui/Skeleton';
import { ModeStatusChips } from '../components/features/common/ModeChips';
import { useMarkRead, useNotifications, useOverview, useSettings } from '../api/hooks';
import { ApiClientError, errorMessage } from '../api/client';
import { timeAgo } from '../lib/format';
import { ORCHARD_TITLE, settingsPath } from '../components/settings/tree/format';
import { usePresence } from '../lib/motion/usePresence';
import { DUR } from '../lib/motion/tokens';
import type { ViewportClass } from './useViewport';
import { PaletteTrigger } from './palette/PaletteTrigger';
import { DownloadAppButton } from '../pages/getapp/DownloadAppButton';

export interface RouteHandle {
  title: string;
  /** A short line above the title. Only when it adds something: never a repeat of the title. */
  eyebrow?: string;
}

function useRouteHandle(): RouteHandle {
  const matches = useMatches();
  for (let i = matches.length - 1; i >= 0; i--) {
    const h = matches[i]?.handle as Partial<RouteHandle> | undefined;
    if (h?.title) return { title: h.title, eyebrow: h.eyebrow };
  }
  return { title: 'Edgeline' };
}

/** Explanations behind the PAPER and DEMO chips (tap, hover or focus). */
const CHIP_TIPS = {
  paper: 'Paper bets: practice, no real money. Nothing is sent to a bookmaker.',
  demo: 'Made-up clubs, players, bookmakers and prices, so you can try the app. None of it is real.',
  unknown:
    "Can't reach Edgeline right now, so the mode is unknown. No bet can be placed until it's back. Check your internet connection." +
    (import.meta.env.DEV ? ' Check that the server is running.' : ''),
  serverError: 'Edgeline answered with an error, so the mode is unknown. Try again in a few seconds.',
};

/**
 * True only for a real network failure: the browser says it is offline, or the request never got an
 * answer (status 0). A server that answered, even with 500 or 503, is not "offline".
 */
export function isOfflineError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  return err instanceof ApiClientError && err.isNetwork && err.status === 0;
}

const STOP_PATH = settingsPath(ORCHARD_TITLE.money, 'Emergency stop');

/** Writes the top bar's height to --topbar-h on <html>, so keyboard focus scrolls clear of the sticky bar. */
function useTopbarHeight(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement;
    const ro = new ResizeObserver(() => root.style.setProperty('--topbar-h', `${Math.ceil(el.getBoundingClientRect().height) + 16}px`));
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty('--topbar-h');
    };
  }, [ref]);
}

function NotificationsButton() {
  const [open, setOpen] = useState(false);
  const { data, isLoading, isError, error } = useNotifications();
  const markRead = useMarkRead();
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const { pathname } = useLocation();
  const unreadOnes = (data ?? []).filter((n) => !n.read);
  const unread = unreadOnes.length;
  // Every unread one first (the badge counts them all), then read ones while there is room for 12.
  const shown = [...unreadOnes, ...(data ?? []).filter((n) => n.read).slice(0, Math.max(0, 12 - unread))];
  const presence = usePresence<HTMLElement>(open, { exitMs: DUR.exit });

  useEffect(() => setOpen(false), [pathname]);

  useDismiss(wrapRef, open, () => setOpen(false), { returnFocus: btnRef });

  return (
    <div className="notif" ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        className="icon-button notif__button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
      >
        {/* Named by its content, not aria-label: the visible "9+" stays part of an honest name
            ("Notifications, 21 unread" from the hidden words, WCAG 2.5.3). */}
        <span className="visually-hidden">Notifications{unread > 0 ? ',' : ''}</span>
        <Bell aria-hidden="true" />
        <Badge count={unread} max={9} label="unread" className="notif__badge" />
      </button>
      {presence.mounted ? (
        <LiquidGlass
          ref={presence.ref}
          variant="card"
          tint="strong"
          className="notif__panel"
          id={panelId}
          role="region"
          aria-label="Notifications"
          data-state={presence.state}
        >
          <p className="notif__heading">Notifications</p>
          {isLoading ? (
            <div className="notif__list">
              <Skeleton height="3rem" label="Loading notifications" />
              <Skeleton height="3rem" />
            </div>
          ) : isError ? (
            <p className="notif__empty">{errorMessage(error)}</p>
          ) : !data || data.length === 0 ? (
            <p className="notif__empty">Nothing new. We will tell you here when a pick arrives or something changes.</p>
          ) : (
            <ul className="notif__list">
              {shown.map((n) => (
                <li key={n.id} className={['notif__item', n.read ? '' : 'is-unread'].join(' ')}>
                  <div className="notif__text">
                    <p className="notif__title">
                      {!n.read ? (
                        <>
                          <span className="notif__dot" aria-hidden="true" />
                          <span className="visually-hidden">Unread: </span>
                        </>
                      ) : null}
                      {n.link ? (
                        <Link to={n.link} onClick={() => !n.read && markRead.mutate(n.id)}>
                          {n.title}
                        </Link>
                      ) : (
                        n.title
                      )}
                    </p>
                    <p className="notif__body">{n.body}</p>
                    <p className="notif__time">{timeAgo(n.createdAtUtc)}</p>
                  </div>
                  {!n.read ? (
                    <button type="button" className="notif__mark" onClick={() => markRead.mutate(n.id)}>
                      Mark read
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </LiquidGlass>
      ) : null}
    </div>
  );
}

/**
 * Page header on the page spine: the title (and an eyebrow only when it adds something) on the left;
 * the stop chip, the PAPER and DEMO chips, the desktop app download (a browser tab on a Mac, Windows or
 * Linux computer, until it is clicked), the search trigger (tablet and desktop) and the bell in a fixed column on the right, aligned on the
 * last baseline. The chip slot is reserved from the first paint ("Checking" chips of the same size),
 * so the bar has the same shape on every page and never shows an empty slot.
 */
export function TopBar({ viewport }: { viewport: ViewportClass }) {
  const handle = useRouteHandle();
  const overview = useOverview();
  const settings = useSettings();
  const ref = useRef<HTMLElement>(null);
  useTopbarHeight(ref);
  const isDemo = overview.data ? overview.data.dataSource === 'DEMO' : undefined;
  const mode = settings.data?.money.mode ?? overview.data?.mode;
  const stopped = settings.data?.money.globalStop ?? overview.data?.globalStop ?? false;
  // The API is down and nothing was loaded before: we cannot say paper or real, so we say that instead of showing nothing.
  const modeUnknown = !mode && !overview.data && !settings.data && (overview.isError || settings.isError);
  // "(offline)" only for a real network error; a server that answered with an error says so instead.
  const offline = modeUnknown && (isOfflineError(overview.error) || isOfflineError(settings.error));

  return (
    <>
      <header ref={ref} className={['topbar', `topbar--${viewport}`, viewport === 'phone' ? '' : 'scroll-depth'].join(' ')}>
        <div className="topbar__titles">
          {/* The eyebrow line is always there (empty when there is nothing to add), so the bar keeps one
              shape on every page and the chips never jump between routes. */}
          {handle.eyebrow ? (
            <p className="eyebrow topbar__eyebrow">{handle.eyebrow}</p>
          ) : (
            <span className="topbar__eyebrow" aria-hidden="true" />
          )}
          <h1 className="topbar__title">{handle.title}</h1>
        </div>
        <div className="topbar__status">
          <div className="topbar__chips">
            {stopped ? (
              <Tooltip content={`Stop betting is on. No bet can be placed until you turn it off in ${STOP_PATH}.`}>
                <button type="button" className="chip-tip stop-chip">
                  <Chip variant="danger" icon={<OctagonX aria-hidden="true" />}>
                    Betting stopped
                  </Chip>
                </button>
              </Tooltip>
            ) : null}
            <ModeStatusChips mode={mode} isDemo={isDemo} modeUnknown={modeUnknown} offline={offline} tips={CHIP_TIPS} />
          </div>
          {viewport !== 'phone' ? <DownloadAppButton /> : null}
          <PaletteTrigger viewport={viewport} />
          <NotificationsButton />
        </div>
      </header>
      <CustomPictureNotice />
    </>
  );
}
