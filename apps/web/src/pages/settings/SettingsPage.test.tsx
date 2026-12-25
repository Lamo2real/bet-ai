import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { deepMerge } from '../../api/hooks';
import { MetaProvider } from '../../api/meta';
import type { Settings } from '../../api/types';
import { META_FIXTURE } from '../../test/metaFixture';
import { ToastProvider } from '../../components/ui/Toast';
import SettingsPage from './SettingsPage';

const DEFAULT_SETTINGS: Settings = META_FIXTURE.defaultSettings;
const mergeSettings = (base: Settings, patch: unknown): Settings => deepMerge<Settings>(base, patch as Record<string, unknown>);

/** openapi-fetch calls fetch with a Request. Reads the parts the fake API needs. */
async function readRequest(input: Request | string, init?: RequestInit) {
  if (typeof input === 'string') {
    return { url: new URL(input, 'http://localhost'), method: init?.method ?? 'GET', text: init?.body ? String(init.body) : '' };
  }
  return { url: new URL(input.url), method: input.method, text: await input.text() };
}

/** Fake matchMedia answering max-width / min-width queries for a given width. */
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

interface Call {
  method: string;
  path: string;
  body: unknown;
}

/** A tiny fake API: settings are kept in memory and PATCH deep-merges like the server. */
function fakeApi(initial: Settings = structuredClone(DEFAULT_SETTINGS)) {
  let settings = initial;
  const calls: Call[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request | string, init?: RequestInit) => {
      const { url, method, text } = await readRequest(input, init);
      const body = text ? JSON.parse(text) : undefined;
      calls.push({ method, path: url.pathname, body });
      if (url.pathname === '/v1/meta') return json(META_FIXTURE);
      if (url.pathname === '/v1/settings' && method === 'GET') return json(settings);
      if (url.pathname === '/v1/settings' && method === 'PATCH') {
        settings = mergeSettings(settings, body);
        return json(settings);
      }
      if (url.pathname === '/v1/stop') {
        settings = mergeSettings(settings, { money: { globalStop: (body as { stopped: boolean }).stopped } });
        return json({ stopped: settings.money.globalStop });
      }
      if (url.pathname === '/v1/accounts') return json({ accounts: [] });
      if (url.pathname === '/v1/fixtures') return json({ fixtures: [] });
      return json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404);
    }),
  );
  return { calls, get settings() { return settings; } };
}

function renderSettings(path: string, width = 1440) {
  mockViewport(width);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const router = createMemoryRouter([{ path: '/settings/*', element: <SettingsPage /> }, { path: '/accounts', element: <p>Accounts page</p> }], {
    initialEntries: [path],
  });
  const utils = render(
    <QueryClientProvider client={qc}>
      <MetaProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </MetaProvider>
    </QueryClientProvider>,
  );
  return { ...utils, router };
}

const originalMatchMedia = window.matchMedia;
afterEach(() => {
  window.matchMedia = originalMatchMedia;
  vi.unstubAllGlobals();
});

describe('Settings on a phone: drill-down', () => {
  it('goes Field -> Orchard -> Tree with a back button and breadcrumb', async () => {
    fakeApi();
    const user = userEvent.setup();
    renderSettings('/settings', 375);

    // Field: four big rows with number, name and current value.
    const field = await screen.findByRole('navigation', { name: 'Settings groups' });
    const rows = within(field).getAllByRole('link');
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent('Money and safety');
    expect(rows[0]).toHaveTextContent('Paper mode');
    expect(screen.queryByRole('tree')).toBeNull();

    // Orchard
    await user.click(rows[0]!);
    const crumbs1 = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    expect(crumbs1).toHaveTextContent(/Settings.*Money and safety/);
    const topics = screen.getByRole('navigation', { name: 'Money and safety topics' });
    await user.click(within(topics).getByRole('link', { name: /Limits/ }));

    // Tree
    const crumbs2 = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    expect(crumbs2).toHaveTextContent(/Settings.*Money and safety.*Limits/);
    expect(within(crumbs2).getByText('Limits')).toHaveAttribute('aria-current', 'page');
    expect(await screen.findByText('Your biggest single bet can be EUR 10.00.')).toBeInTheDocument();

    // Back
    await user.click(screen.getByRole('link', { name: 'Back to Money and safety' }));
    expect(await screen.findByRole('navigation', { name: 'Money and safety topics' })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Back to Settings' }));
    expect(await screen.findByRole('navigation', { name: 'Settings groups' })).toBeInTheDocument();
  });
});

describe('Settings on a desktop', () => {
  it('shows a tree navigator with ARIA roles and arrow-key movement', async () => {
    fakeApi();
    const user = userEvent.setup();
    const { router } = renderSettings('/settings/money/limits');
    const tree = await screen.findByRole('tree', { name: 'Settings' });
    const selected = within(tree).getByRole('treeitem', { selected: true });
    expect(selected).toHaveTextContent('Limits');
    selected.focus();
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(within(tree).getByRole('treeitem', { name: /Emergency stop/ })).toHaveFocus());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/money/stop'));
  });

  it('search finds "bet size" and jumps to it with a highlight', async () => {
    fakeApi();
    const user = userEvent.setup();
    const { router } = renderSettings('/settings/appearance/background');
    await screen.findByRole('tree');
    await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'bet size');
    const results = await screen.findByRole('list', { name: 'Matching settings' });
    await user.click(within(results).getByRole('button', { name: /Biggest single bet/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/money/limits'));
    expect(router.state.location.hash).toBe('#leaf-money-limits-maxStakePerBet');
    await waitFor(() => expect(document.getElementById('leaf-money-limits-maxStakePerBet')).toHaveClass('is-highlighted'));
  });

  it('keeps Real money locked with a padlock and a plain reason', async () => {
    fakeApi();
    renderSettings('/settings/money/mode');
    const real = await screen.findByRole('radio', { name: /Real money/ });
    expect(real).toBeDisabled();
    expect(screen.getByRole('radio', { name: /Paper/ })).toBeChecked();
    expect(screen.getByText('Real-money betting unlocks after a real bookmaker is connected and tested.')).toBeInTheDocument();
    expect(screen.getByText('Locked')).toBeInTheDocument();
  });

  it('asks before saving a risky limit, and Cancel keeps the old value', async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    renderSettings('/settings/money/limits');
    const leaf = await screen.findByText('Biggest single bet');
    const input = within(leaf.closest('.st-leaf') as HTMLElement).getByRole('textbox');
    await user.clear(input);
    await user.type(input, '100');
    await user.tab();

    const dialog = await screen.findByRole('alertdialog', { name: 'Allow bigger bets?' });
    expect(dialog).toHaveTextContent('Your biggest single bet would be EUR 100.00');
    expect(dialog).toHaveTextContent('Now: EUR 10.00');
    expect(api.calls.some((c) => c.method === 'PATCH')).toBe(false);

    await user.click(within(dialog).getByRole('button', { name: 'No, keep it as it is' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(within(leaf.closest('.st-leaf') as HTMLElement).getByRole('textbox')).toHaveValue('10.00');
    expect(api.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('pressing Enter in a limit field opens the question and does not answer it', async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    renderSettings('/settings/money/limits');
    const leaf = await screen.findByText('Biggest single bet');
    const input = within(leaf.closest('.st-leaf') as HTMLElement).getByRole('textbox');
    await user.clear(input);
    await user.type(input, '100{Enter}');

    const dialog = await screen.findByRole('alertdialog', { name: 'Allow bigger bets?' });
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.getByRole('alertdialog')).toBe(dialog);
    expect(api.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('saves a confirmed risky change, shows Saved and offers Undo', async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    renderSettings('/settings/money/limits');
    const leaf = (await screen.findByText('Biggest single bet')).closest('.st-leaf') as HTMLElement;
    const input = within(leaf).getByRole('textbox');
    await user.clear(input);
    await user.type(input, '75');
    await user.tab();
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Yes, raise the limit' }));

    await waitFor(() => expect(api.settings.money.limits.maxStakePerBet).toBe('75.00'));
    expect(api.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ money: { limits: { maxStakePerBet: '75.00' } } });
    expect(await within(leaf).findByText('Saved')).toBeInTheDocument();
    // The fruit updates, and the Saved toast repeats it.
    expect(await within(leaf).findByText('Your biggest single bet can be EUR 75.00.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('saves the Darken the background slider although it previews while moving, and Undo works', async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    renderSettings('/settings/appearance/background');
    const slider = await screen.findByRole('slider', { name: 'Darken the background' });
    const before = DEFAULT_SETTINGS.appearance.backgroundDim;
    const next = before === 60 ? 40 : 60;
    fireEvent.change(slider, { target: { value: String(next) } });
    fireEvent.pointerUp(slider);

    await waitFor(() => expect(api.settings.appearance.backgroundDim).toBe(next));
    const patches = () => api.calls.filter((c) => c.method === 'PATCH');
    expect(patches().map((c) => c.body)).toEqual([{ appearance: { backgroundDim: next } }]);

    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(api.settings.appearance.backgroundDim).toBe(before));
    expect(patches()).toHaveLength(2);
  });

  it('shows plain validation messages inline and does not save bad values', async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    renderSettings('/settings/money/limits');
    const leaf = (await screen.findByText('Biggest single bet')).closest('.st-leaf') as HTMLElement;
    const input = within(leaf).getByRole('textbox');
    await user.clear(input);
    await user.tab();
    expect(await within(leaf).findByText('Type an amount, for example 10.00.')).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(api.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('asks before turning STOP BETTING off, and turns it on without asking', async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    renderSettings('/settings/money/stop');
    const stop = await screen.findByRole('switch', { name: 'Stop betting' });
    expect(stop).toHaveAttribute('aria-checked', 'false');

    await user.click(stop);
    await waitFor(() => expect(api.settings.money.globalStop).toBe(true));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.calls.find((c) => c.path === '/v1/stop')?.body).toEqual({ stopped: true });

    await waitFor(() => expect(screen.getByRole('switch', { name: 'Stop betting' })).toHaveAttribute('aria-checked', 'true'));
    await user.click(screen.getByRole('switch', { name: 'Stop betting' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Allow betting again?' });
    expect(dialog).toHaveTextContent('Betting will be allowed again.');
    expect(api.settings.money.globalStop).toBe(true);
  });

  it('asks before switching off every bet type', async () => {
    const api = fakeApi(mergeSettings(DEFAULT_SETTINGS, { picks: { markets: ['PLAYER_SHOTS'] } }));
    const user = userEvent.setup();
    renderSettings('/settings/picks/markets');
    const chip = await screen.findByRole('button', { name: 'Shots', pressed: true });
    await user.click(chip);
    expect(await screen.findByRole('alertdialog', { name: 'Turn off every bet type?' })).toBeInTheDocument();
    expect(api.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('rejects a background file that is too big, with a plain message', async () => {
    fakeApi();
    renderSettings('/settings/appearance/background');
    const input = await screen.findByLabelText('Choose a picture');
    const big = new File(['x'], 'huge.jpg', { type: 'image/jpeg' });
    Object.defineProperty(big, 'size', { value: 16 * 1024 * 1024 });
    fireEvent.change(input, { target: { files: [big] } });
    expect(await screen.findByText('That picture is too big. Choose one smaller than 15 MB.')).toBeInTheDocument();

    const notImage = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    fireEvent.change(input, { target: { files: [notImage] } });
    expect(await screen.findByText('That file is not a picture. Choose a JPG, PNG or WebP image.')).toBeInTheDocument();
  });

  it('rejects a dropped file that is not a picture, with a plain message', async () => {
    fakeApi();
    renderSettings('/settings/appearance/background');
    const zone = await screen.findByTestId('background-dropzone');
    const notImage = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    fireEvent.drop(zone, { dataTransfer: { files: [notImage] } });
    expect(await screen.findByText('That file is not a picture. Choose a JPG, PNG or WebP image.')).toBeInTheDocument();
  });

  it('resets a branch to safe values only after confirming', async () => {
    const start = structuredClone(DEFAULT_SETTINGS);
    start.money.limits.maxStakePerBet = '25.00';
    const api = fakeApi(start);
    const user = userEvent.setup();
    renderSettings('/settings/money/limits');
    const button = await screen.findAllByRole('button', { name: /to safe values/ });
    await user.click(button[0] as HTMLElement);
    const dialog = await screen.findByRole('alertdialog');
    expect(api.calls.some((c) => c.method === 'PATCH')).toBe(false);
    const confirmButton = within(dialog).getAllByRole('button').find((b) => /reset|yes/i.test(b.textContent ?? ''));
    await user.click(confirmButton as HTMLElement);
    await waitFor(() => expect(api.settings.money.limits.maxStakePerBet).toBe(DEFAULT_SETTINGS.money.limits.maxStakePerBet));
  });

  it('shows designed strategies as "coming later" and locked', async () => {
    fakeApi();
    renderSettings('/settings/picks/strategies');
    const later = await screen.findByRole('heading', { name: 'Coming later' });
    const section = later.closest('section') as HTMLElement;
    const switches = within(section).getAllByRole('switch');
    expect(switches.length).toBeGreaterThan(0);
    for (const s of switches) expect(s).toBeDisabled();
  });

  it('shows the safe defaults read-only when settings cannot load', async () => {
    // The app constants load, but the user's settings cannot.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: Request | string) => {
        const { url } = await readRequest(input);
        if (url.pathname === '/v1/meta') return new Response(JSON.stringify(META_FIXTURE), { status: 200 });
        return Promise.reject(new TypeError('Failed to fetch'));
      }),
    );
    renderSettings('/settings/money/limits');
    expect(await screen.findByText(/could not be loaded, so nothing can be changed/)).toBeInTheDocument();
    const leaf = (await screen.findByText('Biggest single bet')).closest('.st-leaf') as HTMLElement;
    expect(within(leaf).getByRole('textbox')).toBeDisabled();
  });
});

describe('Settings: AI analyst model', () => {
  it('lists every model from meta grouped by provider, and one click saves picks.aiModel', async () => {
    const api = fakeApi();
    renderSettings('/settings/picks/ai');
    const off = await screen.findByRole('radio', { name: /^Off/ });
    expect(off).toBeChecked();
    expect(screen.getByRole('group', { name: 'Anthropic (Claude)' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'OpenAI (GPT)' })).toBeInTheDocument();
    for (const m of META_FIXTURE.aiModels) {
      expect(screen.getByRole('radio', { name: new RegExp(m.displayName.replace(/[.()]/g, '\\$&')) })).toBeInTheDocument();
    }
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: /GPT-6\.3 Astra/ }));
    await waitFor(() => expect(api.settings.picks.aiModel).toBe('gpt-6.3-astra'));
    expect(api.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ picks: { aiModel: 'gpt-6.3-astra' } });
    await user.click(screen.getByRole('radio', { name: /Claude Fable 5\.2/ }));
    await waitFor(() => expect(api.settings.picks.aiModel).toBe('claude-fable-5-2'));
  });
});
