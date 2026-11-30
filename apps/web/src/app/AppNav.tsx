import { useEffect, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { ChevronRight, LogOut } from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { LiquidGlass } from '../components/glass/LiquidGlass';
import { Badge } from '../components/ui/Badge';
import { BottomSheet } from '../components/ui/BottomSheet';
import { useOverview } from '../api/hooks';
import { MORE_ICON, NAV_ITEMS, PHONE_MORE, PHONE_PRIMARY, SECTION_LABELS, isActive, type NavItem } from './nav';
import type { ViewportClass } from './useViewport';

function usePicksWaiting(): number {
  const { data } = useOverview();
  return data?.awaitingRecommendations ?? 0;
}

function ItemBadge({ item, waiting }: { item: NavItem; waiting: number }) {
  if (item.key !== 'picks') return null;
  return <Badge count={waiting} label="picks waiting for you" className="nav-badge" />;
}

/** Phones: glass bottom bar with 4 tabs and More. Labels always under icons. */
export function BottomNav() {
  const { pathname } = useLocation();
  const waiting = usePicksWaiting();
  const auth = useAuth();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreActive = PHONE_MORE.some((i) => isActive(i, pathname));
  const MoreIcon = MORE_ICON;

  useEffect(() => setMoreOpen(false), [pathname]);

  return (
    <>
      <LiquidGlass as="nav" variant="navbar" tint="regular" className="bottom-nav" aria-label="Main">
        <ul className="bottom-nav__list">
          {PHONE_PRIMARY.map((item) => {
            const Icon = item.icon;
            return (
              <li key={item.key}>
                <NavLink to={item.to} end={item.to === '/'} className="bottom-nav__item">
                  <span className="bottom-nav__icon">
                    <Icon aria-hidden="true" />
                    <ItemBadge item={item} waiting={waiting} />
                  </span>
                  <span className="bottom-nav__label">{item.short}</span>
                </NavLink>
              </li>
            );
          })}
          <li>
            <button
              type="button"
              className={['bottom-nav__item', moreActive ? 'active' : ''].join(' ')}
              aria-haspopup="dialog"
              aria-expanded={moreOpen}
              aria-current={moreActive ? 'page' : undefined}
              onClick={() => setMoreOpen(true)}
            >
              <span className="bottom-nav__icon">
                <MoreIcon aria-hidden="true" />
              </span>
              <span className="bottom-nav__label">More</span>
            </button>
          </li>
        </ul>
      </LiquidGlass>
      <BottomSheet open={moreOpen} onClose={() => setMoreOpen(false)} title="More" description="Everything else in bet-ai.">
        <ul className="more-list">
          {PHONE_MORE.map((item) => {
            const Icon = item.icon;
            return (
              <li key={item.key}>
                <NavLink to={item.to} className="more-list__item" onClick={() => setMoreOpen(false)}>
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
          {auth.mode === 'cognito' ? (
            <li>
              <button type="button" className="more-list__item more-list__item--button" onClick={auth.signOut}>
                <span className="more-list__icon">
                  <LogOut aria-hidden="true" />
                </span>
                <span className="more-list__text">
                  <span className="more-list__label">Sign out</span>
                  <span className="more-list__desc">Close bet-ai on this device.</span>
                </span>
              </button>
            </li>
          ) : null}
        </ul>
      </BottomSheet>
    </>
  );
}

/** Tablets: compact rail, icon with a short label under it. */
export function NavRail() {
  const waiting = usePicksWaiting();
  const auth = useAuth();
  return (
    <LiquidGlass as="nav" variant="navbar" tint="regular" className="nav-rail" aria-label="Main">
      <div className="nav-rail__brand" aria-hidden="true">
        <span className="brand-mark" />
      </div>
      <ul className="nav-rail__list">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <li key={item.key}>
              <NavLink to={item.to} end={item.to === '/'} className="nav-rail__item">
                <span className="nav-rail__icon">
                  <Icon aria-hidden="true" />
                  <ItemBadge item={item} waiting={waiting} />
                </span>
                <span className="nav-rail__label">{item.short}</span>
              </NavLink>
            </li>
          );
        })}
      </ul>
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
  const waiting = usePicksWaiting();
  const auth = useAuth();
  const sections = (['today', 'money', 'system'] as const).map((s) => ({
    key: s,
    label: SECTION_LABELS[s],
    items: NAV_ITEMS.filter((i) => i.section === s),
  }));
  return (
    <LiquidGlass as="nav" variant="panel" tint="regular" className="sidebar" aria-label="Main">
      <div className="sidebar__brand">
        <span className="brand-mark" aria-hidden="true" />
        <span className="sidebar__brand-text">
          <span className="sidebar__brand-name">bet-ai</span>
          <span className="sidebar__brand-tag">The AI suggests. You decide.</span>
        </span>
      </div>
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
                  <NavLink to={item.to} end={item.to === '/'} className="sidebar__item">
                    <Icon className="sidebar__icon" aria-hidden="true" />
                    <span className="sidebar__label">{item.label}</span>
                    <ItemBadge item={item} waiting={waiting} />
                  </NavLink>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {auth.mode === 'cognito' ? (
        <div className="sidebar__user">
          <button type="button" className="sidebar__item sidebar__signout" onClick={auth.signOut}>
            <LogOut className="sidebar__icon" aria-hidden="true" />
            <span className="sidebar__label">Sign out</span>
          </button>
        </div>
      ) : null}
    </LiquidGlass>
  );
}

/** Picks the navigation for the current screen width. Exported for tests. */
export function AppNavigation({ viewport }: { viewport: ViewportClass }) {
  if (viewport === 'phone') return <BottomNav />;
  if (viewport === 'tablet') return <NavRail />;
  return <Sidebar />;
}
