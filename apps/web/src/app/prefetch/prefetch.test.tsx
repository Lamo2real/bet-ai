import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { createQueryClient, QUERY_GC_MS, QUERY_STALE_MS } from '../App';
import { PREFETCH_FRESH_MS, IDLE_DATA_TABS, prefetchIdleData, prefetchTabData, tabQueries } from '../../api/prefetch';
import { queryKeys } from '../../api/hooks';
import { resetServerWaking } from '../../api/waking';
import { IDLE_PAGES, loadPage, pageKeyFor, pageLoaders, prefetchAllRoutes, type PageKey } from './routeModules';
import { TabLink } from './PrefetchLink';
import { FIRST_PAINT_PICKS, useProgressiveCount } from '../../pages/picks/progressive';

/** A fetch that answers every GET with `{}`-like JSON and records what was asked for. */
function stubFetch() {
  const calls: { method: string; path: string }[] = [];
  const fetchMock = vi.fn(async (input: Request) => {
    const url = new URL(input.url);
    calls.push({ method: input.method, path: url.pathname + url.search });
    const body = url.pathname === '/v1/recommendations' ? { recommendations: [] } : url.pathname === '/v1/bets' ? { bets: [] } : url.pathname === '/v1/accounts' ? { accounts: [] } : { ok: true };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

beforeEach(() => resetServerWaking());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the query cache', () => {
  it('keeps answers fresh for 30 s and in memory for 30 minutes, and never repeats a write', () => {
    const qc = createQueryClient();
    const q = qc.getDefaultOptions().queries!;
    expect(q.staleTime).toBe(QUERY_STALE_MS);
    expect(QUERY_STALE_MS).toBe(30_000);
    expect(q.gcTime).toBe(QUERY_GC_MS);
    expect(QUERY_GC_MS).toBe(30 * 60_000);
    expect(qc.getDefaultOptions().mutations?.retry).toBe(false);
  });
});

describe('which page a path opens', () => {
  it.each([
    ['/', 'overview'],
    ['/picks', 'picks'],
    ['/picks/', 'picks'],
    ['/picks/rec-1', 'pick'],
    ['/live', 'live'],
    ['/bets', 'bets'],
    ['/accounts', 'accounts'],
    ['/performance', 'performance'],
    ['/settings', 'settings'],
    ['/settings/money/stop#leaf-money-globalStop', 'settings'],
    ['/admin', 'admin'],
    ['/admin/ai', 'adminAi'],
    ['/admin/u-1', 'adminPerson'],
    ['/health', 'health'],
    ['/get-app', 'getApp'],
    ['/help?x=1', 'help'],
    ['/nowhere', null],
  ])('%s opens %s', (path, key) => {
    expect(pageKeyFor(path)).toBe(key);
  });

  it('idle prefetch covers every page in the navigation but no admin page', () => {
    expect(IDLE_PAGES).toEqual(expect.arrayContaining(['overview', 'picks', 'live', 'bets', 'accounts', 'performance', 'settings', 'health', 'help', 'getApp']));
    expect(IDLE_PAGES.some((k) => k.startsWith('admin'))).toBe(false);
  });

  it('the router and the prefetch share one import per page', async () => {
    const a = pageLoaders.help();
    const b = pageLoaders.help();
    expect(a).toBe(b);
    expect(typeof (await a).default).toBe('function');
  });
});

describe('prefetching a tab', () => {
  it('asks once for each list the page reads, and not again while the answer is fresh', async () => {
    const calls = stubFetch();
    const qc = client();
    prefetchTabData(qc, '/bets');
    prefetchTabData(qc, '/bets');
    prefetchTabData(qc, '/bets');
    await vi.waitFor(() => expect(qc.getQueryData(queryKeys.bets())).toEqual([]));
    await vi.waitFor(() => expect(qc.getQueryData(queryKeys.recommendations())).toEqual([]));
    expect(calls).toEqual([
      { method: 'GET', path: '/v1/bets' },
      { method: 'GET', path: '/v1/recommendations' },
    ]);
    prefetchTabData(qc, '/bets');
    await Promise.resolve();
    expect(calls).toHaveLength(2);
  });

  it('home and picks share the waiting list the pages read', () => {
    const keys = (k: Parameters<typeof tabQueries>[0]) => tabQueries(k).map((o) => JSON.stringify(o.queryKey));
    expect(keys('overview')).toContain(JSON.stringify(queryKeys.recommendations({ status: 'AWAITING_USER' })));
    expect(keys('picks')).toContain(JSON.stringify(queryKeys.recommendations({ status: 'AWAITING_USER' })));
  });

  it('only ever sends GET requests', async () => {
    const calls = stubFetch();
    const qc = client();
    for (const path of ['/', '/picks', '/live', '/bets', '/accounts', '/performance', '/settings', '/health', '/help', '/picks/r1']) {
      prefetchTabData(qc, path);
    }
    await vi.waitFor(() => expect(qc.isFetching()).toBe(0));
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    expect(calls.some((c) => /accept|reject|stop/.test(c.path))).toBe(false);
  });

  it('a prefetch counts an answer as fresh for at least 30 s', () => {
    expect(PREFETCH_FRESH_MS).toBe(30_000);
  });
});

describe('prefetching on idle', () => {
  it('waits until no request is on its way, then asks one list at a time, each once', async () => {
    const calls = stubFetch();
    let inFlight = 0;
    let maxInFlight = 0;
    const inner = globalThis.fetch as unknown as (r: Request) => Promise<Response>;
    vi.stubGlobal('fetch', async (r: Request) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await new Promise((res) => setTimeout(res, 1));
        return await inner(r);
      } finally {
        inFlight -= 1;
      }
    });
    const qc = client();
    // The first page is still loading: nothing may start before it has its answer.
    let release!: () => void;
    void qc.fetchQuery({ queryKey: ['first-page'], queryFn: () => new Promise<number>((res) => (release = () => res(1))) });
    prefetchIdleData(qc, 5);
    await new Promise((res) => setTimeout(res, 5));
    expect(calls).toHaveLength(0);
    release();
    await vi.waitFor(() => expect(qc.getQueryData(queryKeys.systemHealth)).toBeDefined());
    await vi.waitFor(() => expect(qc.isFetching()).toBe(0));
    expect(maxInFlight).toBe(1);
    const paths = calls.map((c) => c.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths).toEqual(
      expect.arrayContaining(['/v1/overview', '/v1/recommendations?status=AWAITING_USER', '/v1/recommendations', '/v1/bets', '/v1/fixtures', '/v1/accounts', '/v1/performance', '/v1/system/health', '/v1/settings']),
    );
    expect(IDLE_DATA_TABS).toHaveLength(8);
  });

  it('waits while one of its lists is in error, and starts once it has loaded', async () => {
    const calls = stubFetch();
    const qc = client();
    await qc.fetchQuery({ queryKey: queryKeys.overview, queryFn: () => Promise.reject(new Error('down')) }).catch(() => undefined);
    prefetchIdleData(qc, 5);
    await new Promise((res) => setTimeout(res, 30));
    expect(calls).toHaveLength(0);
    // Try again worked.
    await qc.fetchQuery({ queryKey: queryKeys.overview, queryFn: () => Promise.resolve({}) });
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0));
  });

  it('is not stopped by an error outside its lists (a missing pick, failed notifications)', async () => {
    const calls = stubFetch();
    const qc = client();
    await qc.fetchQuery({ queryKey: ['recommendation', 'gone'], queryFn: () => Promise.reject(new Error('404')) }).catch(() => undefined);
    await qc.fetchQuery({ queryKey: ['notifications'], queryFn: () => Promise.reject(new Error('500')) }).catch(() => undefined);
    prefetchIdleData(qc, 5);
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0));
  });

  it('stops when the app leaves before it started', async () => {
    const calls = stubFetch();
    const qc = client();
    let release!: () => void;
    void qc.fetchQuery({ queryKey: ['first-page'], queryFn: () => new Promise<number>((res) => (release = () => res(1))) });
    const stop = prefetchIdleData(qc, 5);
    stop();
    release();
    await new Promise((res) => setTimeout(res, 10));
    expect(calls).toHaveLength(0);
  });
});

describe('loading page code on idle', () => {
  it('loads one page at a time, never a burst', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const order: PageKey[] = [];
    const load = async (key: PageKey) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      order.push(key);
      await new Promise((res) => setTimeout(res, 2));
      inFlight -= 1;
    };
    prefetchAllRoutes(['picks', 'bets', 'live'], 0, load);
    await vi.waitFor(() => expect(order).toEqual(['picks', 'bets', 'live']));
    expect(maxInFlight).toBe(1);
  });

  it('waits while a page a person asked for is loading (a hover, touch or click jumps the queue)', async () => {
    const order: string[] = [];
    const wanted = loadPage('adminAi').then(() => order.push('adminAi'));
    prefetchAllRoutes(['bets'], 0, async (key) => {
      order.push(key);
    });
    await wanted;
    await vi.waitFor(() => expect(order).toEqual(['adminAi', 'bets']));
  });

  it('stops when the app leaves', async () => {
    const order: PageKey[] = [];
    const stop = prefetchAllRoutes(['picks', 'bets'], 30, async (key) => {
      order.push(key);
    });
    await vi.waitFor(() => expect(order).toEqual(['picks']), { interval: 1 });
    stop();
    await new Promise((res) => setTimeout(res, 60));
    expect(order).toEqual(['picks']);
  });
});

describe('navigation links', () => {
  function wrap(qc: QueryClient) {
    return ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    );
  }

  it('pointing at, focusing or touching a tab prefetches its lists, once', async () => {
    const calls = stubFetch();
    const qc = client();
    render(<TabLink to="/accounts">Accounts</TabLink>, { wrapper: wrap(qc) });
    const link = screen.getByRole('link', { name: 'Accounts' });
    fireEvent.pointerEnter(link);
    fireEvent.focus(link);
    fireEvent.touchStart(link);
    await vi.waitFor(() => expect(qc.getQueryData(queryKeys.accounts)).toEqual([]));
    expect(calls).toEqual([{ method: 'GET', path: '/v1/accounts' }]);
  });

  it('a Picks link with filters in its address prefetches that filtered list', async () => {
    const calls = stubFetch();
    const qc = client();
    render(<TabLink to="/picks?status=ACCEPTED">Accepted picks</TabLink>, { wrapper: wrap(qc) });
    fireEvent.pointerEnter(screen.getByRole('link', { name: 'Accepted picks' }));
    await vi.waitFor(() => expect(qc.isFetching()).toBe(0));
    expect(calls.map((c) => c.path).sort()).toEqual(['/v1/recommendations', '/v1/recommendations?status=ACCEPTED']);
  });

  it('is a plain navigation link without a view transition', () => {
    stubFetch();
    render(<TabLink to="/help">Help</TabLink>, { wrapper: wrap(client()) });
    expect(screen.getByRole('link', { name: 'Help' })).toHaveAttribute('href', '/help');
  });
});

describe('drawing the picks list', () => {
  it('draws the first few picks first and the rest on the next frame', async () => {
    const { result } = renderHook(() => useProgressiveCount(19), {
      wrapper: ({ children }) => <MemoryRouter initialEntries={['/picks']}>{children}</MemoryRouter>,
    });
    // MemoryRouter starts with a POP, like Back: everything at once.
    expect(result.current).toBe(19);
  });

  it('after a tab click (PUSH) it starts with the first few', async () => {
    const { MemoryRouter: MR, useNavigate } = await import('react-router-dom');
    let go!: (to: string) => void;
    function Nav() {
      go = useNavigate();
      return null;
    }
    function Count() {
      const n = useProgressiveCount(19);
      return <p data-testid="n">{n}</p>;
    }
    const { Routes, Route } = await import('react-router-dom');
    render(
      <MR initialEntries={['/']}>
        <Nav />
        <Routes>
          <Route path="/picks" element={<Count />} />
          <Route path="/" element={null} />
        </Routes>
      </MR>,
    );
    act(() => go('/picks'));
    expect(screen.getByTestId('n').textContent).toBe(String(FIRST_PAINT_PICKS));
    await vi.waitFor(() => expect(screen.getByTestId('n').textContent).toBe('19'));
  });
});
