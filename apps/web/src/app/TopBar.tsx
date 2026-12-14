import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation, useMatches } from 'react-router-dom';
import { Bell, Database, FlaskConical, OctagonX, WifiOff } from 'lucide-react';
import { CustomPictureNotice } from '../components/background/CustomPictureNotice';
import { LiquidGlass } from '../components/glass/LiquidGlass';
import { Tooltip } from '../components/ui/Tooltip';
import { Badge } from '../components/ui/Badge';
import { Skeleton } from '../components/ui/Skeleton';
import { useMarkRead, useNotifications, useOverview, useSettings } from '../api/hooks';
import { errorMessage } from '../api/client';
import { timeAgo } from '../lib/format';
import type { ViewportClass } from './useViewport';

export interface RouteHandle {
  title: string;
  /** Empty means no eyebrow: used where it would only repeat the title. */
  eyebrow: string;
}

function useRouteHandle(): RouteHandle {
  const matches = useMatches();
  for (let i = matches.length - 1; i >= 0; i--) {
    const h = matches[i]?.handle as Partial<RouteHandle> | undefined;
    if (h?.title) return { title: h.title, eyebrow: h.eyebrow ?? 'bet-ai' };
  }
  return { title: 'bet-ai', eyebrow: 'bet-ai' };
}

function NotificationsButton() {
  const [open, setOpen] = useState(false);
  const { data, isLoading, isError, error } = useNotifications();
  const markRead = useMarkRead();
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const { pathname } = useLocation();
  const unread = (data ?? []).filter((n) => !n.read).length;

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="notif" ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        className="icon-button notif__button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
        onClick={() => setOpen((v) => !v)}
      >
        <Bell aria-hidden="true" />
        <Badge count={unread} label="unread" className="notif__badge" />
      </button>
      {open ? (
        <LiquidGlass variant="card" tint="strong" className="notif__panel" id={panelId} role="region" aria-label="Notifications">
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
              {data.slice(0, 12).map((n) => (
                <li key={n.id} className={['notif__item', n.read ? '' : 'is-unread'].join(' ')}>
                  <div className="notif__text">
                    <p className="notif__title">
                      {!n.read ? <span className="visually-hidden">Unread: </span> : null}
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

/** Page header: mono eyebrow, heavy title, safety chips and notifications. */
export function TopBar({ viewport }: { viewport: ViewportClass }) {
  const handle = useRouteHandle();
  const overview = useOverview();
  const settings = useSettings();
  const isDemo = overview.data?.dataSource === 'DEMO';
  const mode = settings.data?.money.mode ?? overview.data?.mode;
  const stopped = settings.data?.money.globalStop ?? overview.data?.globalStop ?? false;
  // The API is down and nothing was loaded before: we cannot say paper or real, so we say that instead of showing nothing.
  const modeUnknown = !mode && !overview.data && !settings.data && (overview.isError || settings.isError);

  return (
    <>
    <header className={['topbar', `topbar--${viewport}`].join(' ')}>
      <div className="topbar__titles">
        {handle.eyebrow ? <p className="eyebrow">{handle.eyebrow}</p> : null}
        <h1 className="topbar__title">{handle.title}</h1>
      </div>
      <div className="topbar__status">
        {stopped ? (
          <Tooltip content="Stop betting is on. No bet can be placed until you turn it off in Settings, Money and safety.">
            <button type="button" className="chip chip--danger chip--mono stop-chip">
              <span className="chip__icon">
                <OctagonX aria-hidden="true" />
              </span>
              <span>Stop betting on</span>
            </button>
          </Tooltip>
        ) : null}
        {modeUnknown ? (
          <Tooltip content="We can't reach the server, so we can't tell if this is paper or real money, or if the data is made up. Check that the server is running.">
            <button type="button" className="chip chip--glass chip--mono mode-unknown-chip">
              <span className="chip__icon">
                <WifiOff aria-hidden="true" />
              </span>
              <span>Mode unknown (offline)</span>
            </button>
          </Tooltip>
        ) : null}
        {mode === 'PAPER' ? (
          <Tooltip content="Practice mode. Bets are pretend and no real money moves. Nothing is sent to a bookmaker.">
            <button type="button" className="chip chip--accent chip--mono">
              <span className="chip__icon">
                <FlaskConical aria-hidden="true" />
              </span>
              <span>Paper mode</span>
            </button>
          </Tooltip>
        ) : null}
        {isDemo ? (
          <Tooltip content="These clubs, players, odds and bookmakers are made up for testing. None of it is real.">
            <button type="button" className="chip chip--glass chip--mono">
              <span className="chip__icon">
                <Database aria-hidden="true" />
              </span>
              <span>Demo data</span>
            </button>
          </Tooltip>
        ) : null}
        <NotificationsButton />
      </div>
    </header>
    <CustomPictureNotice />
    </>
  );
}

