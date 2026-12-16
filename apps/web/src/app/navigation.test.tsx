import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { AppNavigation } from './AppNav';
import { useViewport } from './useViewport';

/** Fake matchMedia that answers max-width / min-width queries for a given width. */
function mockViewport(width: number, height = 900, coarse = false) {
  window.matchMedia = ((query: string) => {
    // A comma list matches when any part does ("(max-width: 767.98px), (max-height: 499.98px) and (pointer: coarse)").
    const matches = query.split(',').some((part) => {
      const max = /max-width:\s*([\d.]+)px/.exec(part);
      const min = /min-width:\s*([\d.]+)px/.exec(part);
      const maxH = /max-height:\s*([\d.]+)px/.exec(part);
      let ok = true;
      if (max) ok &&= width <= Number(max[1]);
      if (min) ok &&= width >= Number(min[1]);
      if (maxH) ok &&= height <= Number(maxH[1]);
      if (/pointer:\s*coarse/.test(part)) ok &&= coarse;
      return ok && Boolean(max || min || maxH);
    });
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

function renderAt(width: number, height?: number, coarse?: boolean) {
  mockViewport(width, height, coarse);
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
    expect(links.map((l) => l.textContent)).toEqual(['Home', 'Picks', 'Bets', 'Live']);
    expect(within(nav).getByRole('button', { name: 'More' })).toBeInTheDocument();
  });

  it('phone tabs are icons only on screen, but every tab keeps its word for screen readers and Voice Control', () => {
    renderAt(402);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    for (const item of [...within(nav).getAllByRole('link'), within(nav).getByRole('button', { name: 'More' })]) {
      // The word is real text in a visually hidden span: no aria-label, no title, no tooltip.
      expect(item).not.toHaveAttribute('aria-label');
      expect(item).not.toHaveAttribute('title');
      const visible = [...item.querySelectorAll('span')].filter((el) => !el.closest('.visually-hidden') && el.children.length === 0 && el.textContent);
      expect(visible.every((el) => el.closest('.badge'))).toBe(true);
      expect(item.querySelector('.visually-hidden')?.textContent?.length).toBeGreaterThan(0);
      for (const svg of item.querySelectorAll('svg')) expect(svg).toHaveAttribute('aria-hidden', 'true');
    }
    expect(within(nav).getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  });

  it('phone landscape (874 x 402, touch) gets the bar too, not the rail', () => {
    renderAt(874, 402, true);
    expect(screen.getByTestId('viewport')).toHaveAttribute('data-viewport', 'phone');
    expect(screen.getByRole('navigation', { name: 'Main' })).toHaveClass('bottom-nav');
  });

  it('a short desktop window with a mouse keeps its layout', () => {
    renderAt(1280, 480, false);
    expect(screen.getByTestId('viewport')).toHaveAttribute('data-viewport', 'desktop');
  });

  it('More opens a sheet with the other pages', async () => {
    renderAt(390);
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    const sheet = screen.getByRole('dialog', { name: 'More' });
    const labels = within(sheet)
      .getAllByRole('link')
      .map((l) => l.querySelector('.more-list__label')?.textContent);
    expect(labels).toEqual(['Accounts', 'Results', 'Settings', 'System health', 'Help']);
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
    // 9 pages plus the brand link home. This user is not the administrator, who also gets the People link (11).
    expect(within(nav).getAllByRole('link')).toHaveLength(10);
    expect(within(nav).getByRole('link', { name: 'bet-ai, Home' })).toHaveAttribute('href', '/');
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
