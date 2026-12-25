import { Suspense } from 'react';
import { Outlet, ScrollRestoration } from 'react-router-dom';
import { AppNavigation } from './AppNav';
import { TopBar } from './TopBar';
import { useViewport } from './useViewport';
import { useDemoRefresh } from './useDemoRefresh';
import { usePrefetchOnIdle } from './prefetch/usePrefetch';
import { PaletteProvider } from './palette/PaletteProvider';
import { WhatsNewProvider } from '../whatsnew/WhatsNewProvider';
import { Skeleton } from '../components/ui/Skeleton';
import './shell.css';

function PageFallback() {
  return (
    <div className="page-fallback" aria-busy="true">
      <Skeleton height="9rem" radius="panel" label="Loading page" />
      <Skeleton height="14rem" radius="panel" />
    </div>
  );
}

/**
 * Layout around every page: skip link, navigation for the screen size,
 * top bar and the main landmark. The command palette (Cmd or Ctrl+K) lives here, inside the router.
 */
export function AppShell() {
  const viewport = useViewport();
  // Every page's code and the phone-bar tabs' lists load once the first page is idle.
  usePrefetchOnIdle();
  useDemoRefresh();
  return (
    <PaletteProvider>
      <WhatsNewProvider>
      <div className={['shell', `shell--${viewport}`].join(' ')} data-viewport={viewport}>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        {/* Tab order: skip link, top bar, page, then the navbar. The phone navbar is fixed to the bottom of the window,
            so it can come last in the page without moving on screen. The rail and sidebar stay first. */}
        {viewport !== 'phone' ? <AppNavigation viewport={viewport} /> : null}
        <div className="shell__column">
          <TopBar viewport={viewport} />
          <main id="main" className="shell__main vt-page" tabIndex={-1}>
            <Suspense fallback={<PageFallback />}>
              <Outlet />
            </Suspense>
          </main>
        </div>
        {viewport === 'phone' ? <AppNavigation viewport={viewport} /> : null}
        <ScrollRestoration />
      </div>
      </WhatsNewProvider>
    </PaletteProvider>
  );
}
