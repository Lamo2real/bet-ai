import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, renderHook, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Radio, Timer } from 'lucide-react';
import { MemoryRouter } from 'react-router-dom';
import { ModeStatusChips } from '../components/features/common/ModeChips';
import { Badge } from '../components/ui/Badge';
import { NAV_ITEMS } from './nav';
import { useRouteTransition } from './useRouteTransition';
import { drawTickGrid, PRESETS, TICK_GRID } from '../components/background/presets';
import { Sidebar } from './AppNav';
import { isOfflineError } from './TopBar';
import { ApiClientError } from '../api/client';

afterEach(() => {
  delete document.documentElement.dataset.motion;
  delete (document as { startViewTransition?: unknown }).startViewTransition;
  vi.unstubAllGlobals();
});

describe('mode chips in the top bar', () => {
  it('reserve their slot from the first paint with neutral "checking" chips, never an empty slot', () => {
    const { container } = render(<ModeStatusChips />);
    const chips = container.querySelectorAll('.mode-chips__slot');
    expect(chips).toHaveLength(2);
    for (const c of chips) expect(c).toHaveClass('chip--checking');
    expect(container).toHaveTextContent('Checking mode');
    expect(container).toHaveTextContent('Checking data');
  });

  it('then show PAPER and DEMO in the same slots, with an explanation one tap away', () => {
    const tips = { paper: 'Practice mode.', demo: 'Made up.', unknown: 'Offline.' };
    render(<ModeStatusChips mode="PAPER" isDemo tips={tips} />);
    const paper = screen.getByRole('button', { name: /Paper mode/ });
    const demo = screen.getByRole('button', { name: /Demo data/ });
    expect(paper.querySelector('.mode-chips__slot--mode')).not.toBeNull();
    expect(demo.querySelector('.mode-chips__slot--data')).not.toBeNull();
    // Amber is not used for the chips: it means our estimate and the primary action only.
    expect(paper.querySelector('.chip--accent')).toBeNull();
  });

  it('say the mode is unknown when the server cannot be reached', () => {
    render(<ModeStatusChips modeUnknown />);
    expect(screen.getByText('Mode unknown (offline)')).toBeInTheDocument();
    expect(screen.queryByText('Paper mode')).toBeNull();
  });

  it('say only "Mode unknown" (not offline) when the server answered with an error', () => {
    render(<ModeStatusChips modeUnknown offline={false} />);
    expect(screen.getByText('Mode unknown')).toBeInTheDocument();
    expect(screen.queryByText(/offline/)).toBeNull();
  });

  it('call it offline only for a real network error', () => {
    expect(isOfflineError(new ApiClientError('x', { status: 0, code: 'NETWORK' }))).toBe(true);
    expect(isOfflineError(new ApiClientError('x', { status: 503, code: 'NETWORK' }))).toBe(false);
    expect(isOfflineError(new ApiClientError('x', { status: 500, code: 'HTTP_500' }))).toBe(false);
    const spy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      expect(isOfflineError(new ApiClientError('x', { status: 500, code: 'HTTP_500' }))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('navigation details', () => {
  it('Live uses a clock glyph, not a radio mast', () => {
    const live = NAV_ITEMS.find((i) => i.key === 'live')!;
    expect(live.icon).toBe(Timer);
    expect(live.icon).not.toBe(Radio);
  });

  it('bar badges cap at 9+ while the spoken label keeps the full count', () => {
    const { container } = render(<Badge count={19} max={9} label="picks waiting for you" />);
    expect(container.querySelector('.badge__num')).toHaveTextContent('9+');
    expect(container.querySelector('.visually-hidden')).toHaveTextContent('19 picks waiting for you');
  });

  it('the sidebar shows the count as quiet text after the label, and aria-current marks the page', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ awaitingRecommendations: 19 }), { headers: { 'content-type': 'application/json' } })),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/picks']}>
          <Sidebar />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const picks = within(nav).getByRole('link', { name: /Picks/ });
    expect(picks).toHaveAttribute('aria-current', 'page');
    expect(await within(picks).findByText('19 picks waiting for you')).toHaveClass('visually-hidden');
    expect(picks.querySelector('.sidebar__count')).not.toBeNull();
    expect(picks.querySelector('.badge')).toBeNull();
    // Group labels are sentence case words, not capitals.
    expect(within(nav).getByText('Today').className).toContain('sidebar__section-label');
  });
});

describe('route transitions', () => {
  it('are on only with the View Transitions API and full motion', () => {
    document.documentElement.dataset.motion = 'full';
    expect(renderHook(() => useRouteTransition()).result.current).toBe(false);
    (document as { startViewTransition?: unknown }).startViewTransition = () => ({ finished: Promise.resolve() });
    expect(renderHook(() => useRouteTransition()).result.current).toBe(true);
    document.documentElement.dataset.motion = 'reduced';
    expect(renderHook(() => useRouteTransition()).result.current).toBe(false);
  });
});

describe('Night lines backdrop', () => {
  it('keeps the STRIPES key with a plain words name', () => {
    expect(PRESETS.STRIPES.name).toBe('Night lines');
  });

  it('draws its grid on whole device pixels at 3% white, 40 px apart with 4 px ticks', () => {
    for (const dpr of [1, 2]) {
      const rects: [number, number, number, number][] = [];
      const ctx = {
        fillStyle: '',
        globalCompositeOperation: 'source-over',
        save: () => {},
        restore: () => {},
        getTransform: () => ({ a: dpr }),
        fillRect: (x: number, y: number, w: number, h: number) => rects.push([x, y, w, h]),
      } as unknown as CanvasRenderingContext2D;
      drawTickGrid(ctx, 120, 90);
      expect(ctx.fillStyle).toBe(`rgba(255,255,255,${TICK_GRID.alpha})`);
      expect(TICK_GRID.alpha).toBe(0.03);
      for (const [x, y, w, h] of rects) {
        for (const v of [x, y]) expect(Number.isInteger(v * dpr)).toBe(true);
        // Lines are exactly one device pixel thick.
        expect(Math.min(w, h)).toBe(1 / dpr);
      }
      const verticals = rects.filter(([, y, , h]) => y === 0 && h === 90).map(([x]) => x);
      expect(verticals).toEqual([40, 80]);
      const ticks = rects.filter(([, , , h]) => h === TICK_GRID.tick);
      expect(ticks.length).toBeGreaterThan(0);
    }
  });
});
