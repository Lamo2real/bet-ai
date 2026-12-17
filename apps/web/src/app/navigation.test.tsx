import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { AppNavigation } from './AppNav';
import { useViewport } from './useViewport';

/** Fake matchMedia that answers max-width / min-width queries for a given width. */
function mockViewport(width: number) {
  window.matchMedia = ((query: string) => {
    const max = /max-width:\s*([\d.]+)px/.exec(query);
    const min = /min-width:\s*([\d.]+)px/.exec(query);
    let matches = false;
    if (max) matches = width <= Number(max[1]);
    if (min) matches = width >= Number(min[1]);
    return {
      matches,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    } as unknown as MediaQueryList;
  }) as typeof window.matchMedia;
}

function ResponsiveNav() {
  const viewport = useViewport();
  return (
    <div data-testid="viewport" data-viewport={viewport}>
      <AppNavigation viewport={viewport} />
    </div>
  );
}

function renderAt(width: number) {
  mockViewport(width);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/']}>
        <ResponsiveNav />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  // The nav asks the API how many picks are waiting; keep it pending.
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  vi.unstubAllGlobals();
});

describe('navigation by screen width', () => {
  it.each([320, 375, 430, 767])('phones (%i px) get a bottom bar with 4 tabs and More, no sidebar', (w) => {
    const { container } = renderAt(w);
    expect(screen.getByTestId('viewport')).toHaveAttribute('data-viewport', 'phone');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(nav).toHaveClass('bottom-nav');
    expect(container.querySelector('.sidebar')).toBeNull();
    expect(container.querySelector('.nav-rail')).toBeNull();
    const links = within(nav).getAllByRole('link');
    expect(links.map((l) => l.textContent)).toEqual(['Home', 'Picks', 'Bets', 'Matches']);
    expect(within(nav).getByRole('button', { name: 'More' })).toBeInTheDocument();
  });

  it('phone tabs always show a text label, not only an icon', () => {
    renderAt(390);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    for (const item of within(nav).getAllByRole('link')) {
      expect(item.textContent?.trim().length).toBeGreaterThan(0);
    }
  });

  it('More opens a sheet with the other pages', async () => {
    renderAt(390);
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    const sheet = screen.getByRole('dialog', { name: 'More' });
    const labels = within(sheet)
      .getAllByRole('link')
      .map((l) => l.querySelector('.more-list__label')?.textContent);
    expect(labels).toEqual(['Accounts', 'Results', 'Settings', 'System health', 'Help', 'Stop betting', 'Get the app']);
  });

  it('More has Stop betting, which only opens the switch (focused), never toggles it', async () => {
    renderAt(390);
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    const sheet = screen.getByRole('dialog', { name: 'More' });
    const stop = within(sheet).getByRole('link', { name: /Stop betting/ });
    expect(stop).toHaveAttribute('href', '/settings/money/stop#leaf-money-globalStop');
    // A link, not a switch or a button: one more deliberate tap on the page itself turns it on.
    expect(within(sheet).queryByRole('switch')).toBeNull();
  });

  it('the tablet rail and the desktop System group show Stop betting', () => {
    renderAt(1024);
    const rail = screen.getByRole('navigation', { name: 'Main' });
    expect(within(rail).getByRole('link', { name: 'Stop' })).toHaveAttribute('href', '/settings/money/stop#leaf-money-globalStop');
  });

  it.each([768, 1024, 1179])('tablets (%i px) get the compact rail', (w) => {
    const { container } = renderAt(w);
    expect(screen.getByTestId('viewport')).toHaveAttribute('data-viewport', 'tablet');
    expect(screen.getByRole('navigation', { name: 'Main' })).toHaveClass('nav-rail');
    expect(container.querySelector('.bottom-nav')).toBeNull();
  });

  it.each([1180, 1440, 2560])('desktops (%i px) get the full sidebar with sections', (w) => {
    renderAt(w);
    expect(screen.getByTestId('viewport')).toHaveAttribute('data-viewport', 'desktop');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(nav).toHaveClass('sidebar');
    expect(within(nav).getByText('Today')).toBeInTheDocument();
    expect(within(nav).getByText('Money')).toBeInTheDocument();
    expect(within(nav).getByText('System')).toBeInTheDocument();
    // 9 pages, Stop betting at the end of System, Get the app at the foot and the brand link home. This user is not the administrator, who also gets the People link (13).
    expect(within(nav).getAllByRole('link')).toHaveLength(12);
    expect(within(nav).getByRole('link', { name: 'bet-ai, Home' })).toHaveAttribute('href', '/');
    const system = within(nav).getByRole('list', { name: 'System' });
    expect(within(system).getAllByRole('link').map((l) => l.textContent)).toEqual(['Settings', 'System health', 'Help', 'Stop betting']);
  });

  it('for the administrator, Stop betting stays the last item, after People', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: Request | string) => {
        const url = new URL(typeof input === 'string' ? input : input.url);
        if (url.pathname === '/v1/me') {
          return new Response(JSON.stringify({ id: 'me', displayName: 'me', email: null, authMode: 'cognito', role: 'ADMIN' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Promise<Response>(() => {});
      }),
    );
    renderAt(1440);
    const system = within(screen.getByRole('navigation', { name: 'Main' })).getByRole('list', { name: 'System' });
    await waitFor(() =>
      expect(within(system).getAllByRole('link').map((l) => l.textContent)).toEqual(['Settings', 'System health', 'Help', 'People', 'Stop betting']),
    );
    cleanup();

    renderAt(1024);
    const rail = screen.getByRole('navigation', { name: 'Main' });
    await waitFor(() => expect(within(rail).getAllByRole('link').map((l) => l.textContent).slice(-3)).toEqual(['People', 'Stop', 'Get app']));
    cleanup();

    // Phone More sheet: People, then Stop betting.
    renderAt(390);
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    const sheet = screen.getByRole('dialog', { name: 'More' });
    await waitFor(() =>
      expect(
        within(sheet)
          .getAllByRole('link')
          .map((l) => l.querySelector('.more-list__label')?.textContent)
          .slice(-3),
      ).toEqual(['People', 'Stop betting', 'Get the app']),
    );
  });

  it.each([390, 1024, 1440])('Get the app is in the navigation at %i px, outside the page list', async (w) => {
    renderAt(w);
    if (w === 390) await userEvent.click(screen.getByRole('button', { name: 'More' }));
    const scope = w === 390 ? screen.getByRole('dialog', { name: 'More' }) : screen.getByRole('navigation', { name: 'Main' });
    const link = within(scope).getByRole('link', { name: /Get (the )?app/ });
    expect(link).toHaveAttribute('href', '/get-app');
    if (w === 1440) {
      const system = within(scope).getByRole('list', { name: 'System' });
      expect(within(system).queryByRole('link', { name: /Get the app/ })).toBeNull();
    }
  });

  it('the rail mark links home too and never takes the current page mark', () => {
    renderAt(1024);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const brand = within(nav).getByRole('link', { name: 'bet-ai, Home' });
    expect(brand).toHaveAttribute('href', '/');
    expect(brand).not.toHaveAttribute('aria-current');
  });

  it('marks the current page', () => {
    renderAt(1440);
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  });
});
