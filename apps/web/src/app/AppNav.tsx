import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { ChevronRight, LogOut, Search } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { LiquidGlass } from '../components/glass/LiquidGlass';
import { Badge } from '../components/ui/Badge';
import { BrandLockup } from '../components/ui/Brand';
import { BottomSheet } from '../components/ui/BottomSheet';
import { SlidingIndicator } from '../components/ui/SlidingIndicator';
import { useMe, useOverview } from '../api/hooks';
import { ADMIN_ITEM, GET_APP_ITEM, MORE_ICON, NAV_ITEMS, PHONE_MORE, PHONE_PRIMARY, SECTION_LABELS, STOP_ITEM, isActive, type NavItem } from './nav';
import { useRouteTransition } from './useRouteTransition';
import { usePalette } from './palette/PaletteProvider';
import type { ViewportClass } from './useViewport';

/** Picks waiting. 0 until the overview loads, and a badge or count is never shown for 0. */
function usePicksWaiting(): number {
  const { data } = useOverview();
  return data?.awaitingRecommendations ?? 0;
}

const StopIcon = STOP_ITEM.icon;
const GetAppIcon = GET_APP_ITEM.icon;

/** The active item carries aria-current="page" (NavLink sets it). It is the only source of truth for the pill. */
const ACTIVE = '[aria-current="page"]';

/**
 * Corner badge on the tablet rail: neutral glass, tabular number, "99+" above 99 (the same count the
 * sidebar shows). The phone bar caps at "9+" so the badge stays inside the icon. The spoken label always
 * has the full count ("19 picks waiting for you").
 */
function ItemBadge({ item, waiting }: { item: NavItem; waiting: number }) {
  if (item.key !== 'picks') return null;
  return <Badge count={waiting} label="picks waiting for you" className="nav-badge" />;
}

/** Sidebar count: quiet tabular figure after the label ("Picks 19"). Spoken as "19 picks waiting for you". */
function ItemCount({ item, waiting }: { item: NavItem; waiting: number }) {
  if (item.key !== 'picks' || waiting <= 0) return null;
  return (
    <span className="sidebar__count">
      <span aria-hidden="true">{waiting}</span>
      <span className="visually-hidden">{`${waiting} picks waiting for you`}</span>
    </span>
  );
}

/** The navigation lists. The administrator gets one more page, People. */
function useNavItems(): { all: NavItem[]; more: NavItem[] } {
  const { data } = useMe();
  const admin = data?.role === 'ADMIN';
  return useMemo(
    () => (admin ? { all: [...NAV_ITEMS, ADMIN_ITEM], more: [...PHONE_MORE, ADMIN_ITEM] } : { all: NAV_ITEMS, more: PHONE_MORE }),
    [admin],
  );
}

/**
 * Phones: a floating glass tab bar with 4 tabs and More, icons only. Each tab carries its word as hidden
 * text (not aria-label), so screen readers, translation and Voice Control ("tap Picks") all get it, and
 * there is no tooltip. The current tab has aria-current="page".
 */
export function BottomNav() {
  const { pathname } = useLocation();
  const waiting = usePicksWaiting();
  const auth = useAuth();
  const transition = useRouteTransition();
  const [moreOpen, setMoreOpen] = useState(false);
  const nav = useNavItems();
  const moreActive = nav.more.some((i) => isActive(i, pathname)) || isActive(GET_APP_ITEM, pathname);
  const MoreIcon = MORE_ICON;
  const trackRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const palette = usePalette();

  useEffect(() => setMoreOpen(false), [pathname]);

  return (
    <>
      <LiquidGlass as="nav" variant="navbar" tint="regular" className="bottom-nav" aria-label="Main">
        {/* The pill sits beside the list (a list holds only items) in one positioned track. */}
        <div className="bottom-nav__track nav-track" ref={trackRef}>
          <SlidingIndicator
            containerRef={trackRef}
            selector={ACTIVE}
            selectedKey={`${pathname}|${moreActive}`}
            axis="x"
            className="nav-pill"
          />
          <ul className="bottom-nav__list">
            {PHONE_PRIMARY.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.key}>
                  <NavLink to={item.to} end={item.to === '/'} className="bottom-nav__item" viewTransition={transition}>
                    <span className="bottom-nav__icon">
                      <Icon aria-hidden="true" />
                      {item.key === 'picks' ? <Badge count={waiting} max={9} label="waiting" className="nav-badge" silent /> : null}
                    </span>
                    <span className="visually-hidden">
                      {item.key === 'picks' && waiting > 0 ? `${item.short}, ${waiting} waiting` : item.short}
                    </span>
                  </NavLink>
                </li>
              );
            })}
            <li>
              <button
                ref={moreRef}
                type="button"
                className={['bottom-nav__item', moreActive ? 'active' : ''].join(' ')}
                aria-haspopup="dialog"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen(true)}
              >
                <span className="bottom-nav__icon">
                  <MoreIcon aria-hidden="true" />
                </span>
                <span className="visually-hidden">More</span>
              </button>
            </li>
          </ul>
        </div>
      </LiquidGlass>
      <BottomSheet
        open={moreOpen}
        onClose={() => setMoreOpen(false)}
        title="More"
        stickyFooter={
          auth.mode === 'cognito' ? (
            // Pinned under the list, so Sign out never needs a scroll to reach.
            <button type="button" className="more-list__item more-list__item--button more-list__signout" onClick={auth.signOut}>
              <span className="more-list__icon">
                <LogOut aria-hidden="true" />
              </span>
              <span className="more-list__text">
                <span className="more-list__label">Sign out</span>
                <span className="more-list__desc">Close bet-ai on this device.</span>
              </span>
            </button>
          ) : undefined
        }
      >
        <ul className="more-list">
          {palette ? (
            <li>
              <button
                type="button"
                className="more-list__item more-list__item--button"
                aria-haspopup="dialog"
                onClick={() => {
                  setMoreOpen(false);
                  // After the sheet has handed focus back to More, so the palette keeps it.
                  setTimeout(() => palette.open({ returnFocus: moreRef.current }), 0);
                }}
              >
                <span className="more-list__icon">
                  <Search aria-hidden="true" />
                </span>
                <span className="more-list__text">
                  <span className="more-list__label">Search</span>
                  <span className="more-list__desc">Find any page or setting and go straight there.</span>
                </span>
                <ChevronRight className="more-list__chevron" aria-hidden="true" />
              </button>
            </li>
          ) : null}
          {nav.more.map((item) => {
            const Icon = item.icon;
            return (
              <li key={item.key}>
                <NavLink to={item.to} className="more-list__item" viewTransition={transition} onClick={() => setMoreOpen(false)}>
                  <span className="more-list__icon">
                    <Icon aria-hidden="true" />
                  </span>
                  <span className="more-list__text">
                    <span className="more-list__label">{item.label}</span>
                    <span className="more-list__desc">{item.description}</span>
                  </span>
                  <ChevronRight className="more-list__chevron" aria-hidden="true" />
                </NavLink>
              </li>
            );
          })}
          <li>
            {/* Opens the Emergency stop switch, focused. Turning it on is one more deliberate tap there. */}
            <Link to={STOP_ITEM.to} className="more-list__item nav-stop" data-whatsnew="nav-stop" viewTransition={transition} onClick={() => setMoreOpen(false)}>
              <span className="more-list__icon">
                <StopIcon aria-hidden="true" />
              </span>
              <span className="more-list__text">
                <span className="more-list__label">{STOP_ITEM.label}</span>
                <span className="more-list__desc">{STOP_ITEM.description}</span>
              </span>
              <ChevronRight className="more-list__chevron" aria-hidden="true" />
            </Link>
          </li>
          <li>
            <NavLink to={GET_APP_ITEM.to} className="more-list__item" viewTransition={transition} onClick={() => setMoreOpen(false)}>
              <span className="more-list__icon">
                <GetAppIcon aria-hidden="true" />
              </span>
              <span className="more-list__text">
                <span className="more-list__label">{GET_APP_ITEM.label}</span>
                <span className="more-list__desc">{GET_APP_ITEM.description}</span>
              </span>
              <ChevronRight className="more-list__chevron" aria-hidden="true" />
            </NavLink>
          </li>
        </ul>
      </BottomSheet>
    </>
  );
}

/** Tablets: compact rail, icon with a short label under it. */
export function NavRail() {
  const { pathname } = useLocation();
  const waiting = usePicksWaiting();
  const auth = useAuth();
  const transition = useRouteTransition();
  const nav = useNavItems();
  const trackRef = useRef<HTMLDivElement>(null);
  return (
    <LiquidGlass as="nav" variant="navbar" tint="regular" className="nav-rail" aria-label="Main">
      {/* The mark links home. Plain Link, not NavLink: it never takes aria-current, so the pill ignores it. */}
      <Link to="/" className="nav-rail__brand" aria-label="bet-ai, Home" viewTransition={transition}>
        <BrandLockup size={24} markOnly />
      </Link>
      <div className="nav-rail__track nav-track" ref={trackRef}>
        <SlidingIndicator containerRef={trackRef} selector={ACTIVE} selectedKey={pathname} axis="y" className="nav-pill" />
        <ul className="nav-rail__list">
          {nav.all.map((item) => {
            const Icon = item.icon;
            return (
              <li key={item.key}>
                <NavLink to={item.to} end={item.to === '/'} className="nav-rail__item" viewTransition={transition}>
                  <span className="nav-rail__icon">
                    <Icon aria-hidden="true" />
                    <ItemBadge item={item} waiting={waiting} />
                  </span>
                  <span className="nav-rail__label">{item.short}</span>
                </NavLink>
              </li>
            );
          })}
          <li>
            <Link to={STOP_ITEM.to} className="nav-rail__item nav-stop" data-whatsnew="nav-stop" viewTransition={transition}>
              <span className="nav-rail__icon">
                <StopIcon aria-hidden="true" />
              </span>
              <span className="nav-rail__label">{STOP_ITEM.short}</span>
            </Link>
          </li>
        </ul>
      </div>
      <NavLink to={GET_APP_ITEM.to} className="nav-rail__item nav-rail__getapp" viewTransition={transition}>
        <span className="nav-rail__icon">
          <GetAppIcon aria-hidden="true" />
        </span>
        <span className="nav-rail__label">{GET_APP_ITEM.short}</span>
      </NavLink>
      {auth.mode === 'cognito' ? (
        <button type="button" className="nav-rail__item nav-rail__signout" onClick={auth.signOut}>
          <span className="nav-rail__icon">
            <LogOut aria-hidden="true" />
          </span>
          <span className="nav-rail__label">Sign out</span>
        </button>
      ) : null}
    </LiquidGlass>
  );
}

/** Desktops: sidebar with sections and full labels. */
export function Sidebar() {
  const { pathname } = useLocation();
  const waiting = usePicksWaiting();
  const auth = useAuth();
  const transition = useRouteTransition();
  const nav = useNavItems();
  const sectionsRef = useRef<HTMLDivElement>(null);
  const sections = (['today', 'money', 'system'] as const).map((s) => ({
    key: s,
    label: SECTION_LABELS[s],
    items: nav.all.filter((i) => i.section === s),
  }));
  return (
    <LiquidGlass as="nav" variant="panel" tint="regular" className="sidebar" aria-label="Main">
      <div className="sidebar__brand">
        <Link to="/" className="sidebar__brand-link" aria-label="bet-ai, Home" viewTransition={transition}>
          <BrandLockup size={16} />
        </Link>
        <span className="sidebar__brand-tag">The AI reads. You decide.</span>
      </div>
      {/* One positioned track for all sections, so the pill glides between them too. */}
      <div className="sidebar__sections nav-track" ref={sectionsRef}>
        <SlidingIndicator containerRef={sectionsRef} selector={ACTIVE} selectedKey={pathname} axis="y" className="nav-pill" />
        {sections.map((section) => (
          <div key={section.key} className="sidebar__section">
            <p className="sidebar__section-label" id={`nav-section-${section.key}`}>
              {section.label}
            </p>
            <ul className="sidebar__list" aria-labelledby={`nav-section-${section.key}`}>
              {section.items.map((item) => {
                const Icon = item.icon;
                return (
                  <li key={item.key}>
                    <NavLink to={item.to} end={item.to === '/'} className="sidebar__item" viewTransition={transition}>
                      <Icon className="sidebar__icon" aria-hidden="true" />
                      <span className="sidebar__label">{item.label}</span>
                      <ItemCount item={item} waiting={waiting} />
                    </NavLink>
                  </li>
                );
              })}
              {section.key === 'system' ? (
                <li>
                  <Link to={STOP_ITEM.to} className="sidebar__item nav-stop" data-whatsnew="nav-stop" viewTransition={transition}>
                    <StopIcon className="sidebar__icon" aria-hidden="true" />
                    <span className="sidebar__label">{STOP_ITEM.label}</span>
                  </Link>
                </li>
              ) : null}
            </ul>
          </div>
        ))}
      </div>
      <div className="sidebar__user">
        <NavLink to={GET_APP_ITEM.to} className="sidebar__item" viewTransition={transition}>
          <GetAppIcon className="sidebar__icon" aria-hidden="true" />
          <span className="sidebar__label">{GET_APP_ITEM.label}</span>
        </NavLink>
        {auth.mode === 'cognito' ? (
          <button type="button" className="sidebar__item sidebar__signout" onClick={auth.signOut}>
            <LogOut className="sidebar__icon" aria-hidden="true" />
            <span className="sidebar__label">Sign out</span>
          </button>
        ) : null}
      </div>
    </LiquidGlass>
  );
}

/** Picks the navigation for the current screen width. Exported for tests. */
export function AppNavigation({ viewport }: { viewport: ViewportClass }) {
  if (viewport === 'phone') return <BottomNav />;
  if (viewport === 'tablet') return <NavRail />;
  return <Sidebar />;
}
