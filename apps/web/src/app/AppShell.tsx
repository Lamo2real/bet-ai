import { Suspense } from 'react';
import { Outlet, ScrollRestoration } from 'react-router-dom';
import { AppNavigation } from './AppNav';
import { TopBar } from './TopBar';
import { useViewport } from './useViewport';
import { Skeleton } from '../components/ui/Skeleton';
import './shell.css';

function PageFallback() {
  return (
    <div className="page-fallback" aria-busy="true">
      <Skeleton height="9rem" radius="var(--radius-xl)" label="Loading page" />
      <Skeleton height="14rem" radius="var(--radius-xl)" />
    </div>
  );
}

/**
 * Layout around every page: skip link, navigation for the screen size,
 * top bar and the main landmark.
 */
export function AppShell() {
  const viewport = useViewport();
  return (
    <div className={['shell', `shell--${viewport}`].join(' ')} data-viewport={viewport}>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <AppNavigation viewport={viewport} />
      <div className="shell__column">
        <TopBar viewport={viewport} />
        <main id="main" className="shell__main" tabIndex={-1}>
          <Suspense fallback={<PageFallback />}>
            <Outlet />
          </Suspense>
        </main>
      </div>
      <ScrollRestoration />
    </div>
  );
}
