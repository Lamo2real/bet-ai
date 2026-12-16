import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryRouter, useLocation } from 'react-router-dom';
import { deepMerge } from '../../api/hooks';
import { setMeta } from '../../api/meta';
import type { Settings } from '../../api/types';
import { META_FIXTURE } from '../../test/metaFixture';
import { ToastProvider } from '../../components/ui/Toast';
import { BottomNav } from '../AppNav';
import { PALETTE_PAGES } from '../nav';
import { PaletteProvider } from './PaletteProvider';
import { PaletteTrigger } from './PaletteTrigger';
import { PREFERENCE_PATHS, buildPaletteGroups, flatItems, stepIndex } from './paletteItems';
import { isApplePlatform, isEditableTarget, mayOpenFrom, shortcutKind, shortcutLabel } from './shortcut';

const SETTINGS: Settings = META_FIXTURE.defaultSettings;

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

/** Settings in memory; PATCH deep-merges like the server and is recorded. */
function fakeApi(initial: Settings = structuredClone(SETTINGS)) {
  let settings = initial;
  const patches: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request | string, init?: RequestInit) => {
      const req = typeof input === 'string' ? new Request(new URL(input, 'http://localhost'), init) : input;
      const url = new URL(req.url);
      const text = await req.text();
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      if (url.pathname === '/v1/settings' && req.method === 'GET') return json(settings);
      if (url.pathname === '/v1/settings' && req.method === 'PATCH') {
        const body = JSON.parse(text) as Record<string, unknown>;
        patches.push(body);
        settings = deepMerge<Settings>(settings, body);
        return json(settings);
      }
      if (url.pathname === '/v1/meta') return json(META_FIXTURE);
      return json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404);
    }),
  );
  return { patches };
}

function Where() {
  const loc = useLocation();
  return <p data-testid="where">{`${loc.pathname}${loc.hash}`}</p>;
}

function renderPalette({ width = 1440, path = '/' }: { width?: number; path?: string } = {}) {
  mockViewport(width);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Shell = () => (
    <PaletteProvider>
      <header>
        <PaletteTrigger viewport={width < 768 ? 'phone' : width >= 1180 ? 'desktop' : 'tablet'} />
      </header>
      <main>
        <button type="button">Somewhere on the page</button>
        <label>
          Notes
          <input type="text" />
        </label>
      </main>
      {width < 768 ? <BottomNav /> : null}
      <Where />
    </PaletteProvider>
  );
  const router = createMemoryRouter([{ path: '*', element: <Shell /> }], { initialEntries: [path] });
  const utils = render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { ...utils, router, qc };
}

beforeAll(() => setMeta(META_FIXTURE));

afterEach(() => {
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.motion;
});

describe('palette contents', () => {
  it('lists every page with an empty search, in navigation order, and marks the current one', () => {
    const groups = buildPaletteGroups('', { pathname: '/bets', settings: SETTINGS });
    const pages = groups.find((g) => g.id === 'pages')!;
    expect(pages.items.map((i) => i.label)).toEqual(PALETTE_PAGES.map((n) => n.label));
    expect(pages.items.map((i) => i.label)).toEqual([
      'Home',
      'Picks',
      'Live matches',
      'My bets',
      'Accounts',
      'Results',
      'Settings',
      'System health',
      'Help',
      'Get the app',
    ]);
    const current = pages.items.filter((i) => i.kind === 'page' && i.current).map((i) => i.label);
    expect(current).toEqual(['My bets']);
  });

  it('finds pages by everyday words, not only by their names', () => {
    const first = (q: string) => flatItems(buildPaletteGroups(q, { pathname: '/', settings: SETTINGS }))[0]?.label;
    expect(first('bets')).toBe('My bets');
    expect(first('glossary')).toBe('Help');
    expect(first('download')).toBe('Get the app');
    expect(first('dmg')).toBe('Get the app');
    expect(first('bookmaker')).toBe('Accounts');
    expect(first('health')).toBe('System health');
  });

  it('jumps to single settings through the Settings search index, with the leaf in the hash', () => {
    const groups = buildPaletteGroups('background', { pathname: '/', settings: SETTINGS });
    const settings = groups.find((g) => g.id === 'settings')!;
    expect(settings.items.length).toBeGreaterThan(0);
    const hit = settings.items[0]!;
    expect(hit.kind).toBe('setting');
    expect(hit.kind === 'setting' && hit.to).toMatch(/^\/settings\/appearance\/[\w-]+#leaf-/);
  });

  it('offers only the motion and glass choices that are not the current one', () => {
    const prefs = buildPaletteGroups('', { pathname: '/', settings: SETTINGS }).find((g) => g.id === 'preferences')!;
    const labels = prefs.items.map((i) => i.label);
    // DEFAULT settings: motion follows the device, glass is full.
    expect(SETTINGS.appearance.motion).toBe('SYSTEM');
    expect(labels).toEqual(['Motion: reduced', 'Motion: full', 'Glass effect: lite', 'Glass effect: off']);
  });

  it('disables the preferences while settings are not loaded', () => {
    const prefs = buildPaletteGroups('motion', { pathname: '/', settings: undefined }).find((g) => g.id === 'preferences')!;
    expect(prefs.items.length).toBeGreaterThan(0);
    for (const p of prefs.items) expect(p.kind === 'preference' && p.disabled).toBe(true);
  });

  it('never offers a bet action, a stake change or the stop switch, for any search', () => {
    const queries = ['', 'accept', 'accept bet', 'bet', "don't bet", 'dont', 'skip', 'stake', 'stop', 'stop betting', 'place', 'limit', 'money'];
    for (const q of queries) {
      for (const item of flatItems(buildPaletteGroups(q, { pathname: '/', settings: SETTINGS }))) {
        expect(['page', 'setting', 'preference']).toContain(item.kind);
        // Pages and settings only navigate; the only values the palette can write are two appearance settings.
        if (item.kind === 'preference') expect(PREFERENCE_PATHS).toContain(item.path);
        else expect(item.to.startsWith('/')).toBe(true);
        expect(item.label).not.toMatch(/accept bet|don.?t bet|place bet|stop betting/i);
        // The stop switch is never listed, not even as a setting to open.
        expect(item.id).not.toBe('setting-money-globalStop');
        // Money settings (stakes, limits) may only be opened, never changed from here.
        if (item.kind === 'preference') expect(item.path.startsWith('money.')).toBe(false);
      }
    }
    expect([...PREFERENCE_PATHS]).toEqual(['appearance.motion', 'appearance.glass']);
  });

  it('points "stop", "stop betting" and "emergency" to the Emergency stop page, without focusing the switch', () => {
    for (const q of ['stop', 'stop betting', 'emergency', 'Emergency stop']) {
      const items = flatItems(buildPaletteGroups(q, { pathname: '/', settings: SETTINGS }));
      const hit = items.find((i) => i.id === 'page-emergency-stop');
      expect(hit, q).toBeDefined();
      expect(hit!.kind).toBe('page');
      expect(hit!.label).toBe('Emergency stop (Settings, Money & Safety)');
      // The branch page only: no #leaf- hash, so the switch is not focused, and nothing is written.
      if (hit!.kind === 'page') expect(hit!.to).toBe('/settings/money/stop');
    }
    // Not for unrelated searches, and not in the full list.
    for (const q of ['', 'bet', 'bets', 'limit', 'picks']) {
      expect(flatItems(buildPaletteGroups(q, { pathname: '/', settings: SETTINGS })).some((i) => i.id === 'page-emergency-stop'), q).toBe(false);
    }
  });

  it('offers pages only while the app constants (and so the Settings index) are not loaded', () => {
    setMeta(null);
    try {
      const groups = buildPaletteGroups('motion', { pathname: '/', settings: SETTINGS });
      expect(groups.map((g) => g.id)).toEqual([]);
      expect(buildPaletteGroups('', { pathname: '/', settings: SETTINGS }).map((g) => g.id)).toEqual(['pages']);
    } finally {
      setMeta(META_FIXTURE);
    }
  });

  it('arrow keys wrap at both ends', () => {
    expect(stepIndex(0, 1, 3)).toBe(1);
    expect(stepIndex(2, 1, 3)).toBe(0);
    expect(stepIndex(0, -1, 3)).toBe(2);
    expect(stepIndex(-1, 1, 3)).toBe(0);
    expect(stepIndex(0, 1, 0)).toBe(-1);
  });
});

describe('palette shortcut rules', () => {
  const key = (over: Partial<KeyboardEvent>) => ({ key: 'k', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...over });

  it('is Cmd+K on Apple devices and Ctrl+K elsewhere, plus a plain "/"', () => {
    expect(shortcutKind(key({ metaKey: true }), true)).toBe('mod-k');
    expect(shortcutKind(key({ ctrlKey: true }), true)).toBeNull();
    expect(shortcutKind(key({ ctrlKey: true }), false)).toBe('mod-k');
    expect(shortcutKind(key({ metaKey: true }), false)).toBeNull();
    expect(shortcutKind(key({ key: 'K', ctrlKey: true, shiftKey: true }), false)).toBeNull();
    expect(shortcutKind(key({ key: '/' }), false)).toBe('slash');
    expect(shortcutKind(key({ key: '/', ctrlKey: true }), false)).toBeNull();
    expect(shortcutKind(key({ ctrlKey: true, isComposing: true }), false)).toBeNull();
    expect(shortcutLabel(true)).toBe('⌘K');
    expect(shortcutLabel(false)).toBe('Ctrl K');
    expect(isApplePlatform({ platform: 'MacIntel', userAgent: '' })).toBe(true);
    expect(isApplePlatform({ platform: 'Linux x86_64', userAgent: '' })).toBe(false);
  });

  it('leaves text fields alone and never opens over another modal', () => {
    const input = document.createElement('input');
    const checkbox = Object.assign(document.createElement('input'), { type: 'checkbox' });
    const area = document.createElement('textarea');
    const button = document.createElement('button');
    expect(isEditableTarget(input)).toBe(true);
    expect(isEditableTarget(area)).toBe(true);
    expect(isEditableTarget(checkbox)).toBe(false);
    expect(isEditableTarget(button)).toBe(false);
    expect(mayOpenFrom(button)).toBe(true);
    const sheet = document.createElement('div');
    sheet.setAttribute('aria-modal', 'true');
    document.body.append(sheet);
    expect(mayOpenFrom(button)).toBe(false);
    sheet.remove();
  });
});

describe('command palette', () => {
  it('opens from the top bar trigger as a modal combobox and gives focus back on Escape', async () => {
    fakeApi();
    const user = userEvent.setup();
    renderPalette();
    const trigger = screen.getByRole('button', { name: 'Search' });
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    expect(trigger).toHaveAttribute('aria-keyshortcuts');
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Search and go to' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const box = within(dialog).getByRole('combobox', { name: 'Search pages and settings' });
    expect(box).toHaveFocus();
    const list = within(dialog).getByRole('listbox');
    expect(box).toHaveAttribute('aria-controls', list.id);
    const first = within(list).getAllByRole('option')[0]!;
    expect(box).toHaveAttribute('aria-activedescendant', first.id);
    expect(first).toHaveAttribute('aria-selected', 'true');
    expect(within(list).getByRole('group', { name: 'Pages' })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it('opens with Ctrl+K (or Cmd+K) and "/" from the page, but not from a text field', async () => {
    fakeApi();
    const user = userEvent.setup();
    renderPalette();
    const pageButton = screen.getByRole('button', { name: 'Somewhere on the page' });
    pageButton.focus();
    const mod = isApplePlatform() ? 'Meta' : 'Control';
    await user.keyboard(`{${mod}>}k{/${mod}}`);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(pageButton).toHaveFocus();

    await user.keyboard('/');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    // "/" is a normal letter once the field has focus.
    await user.keyboard('/');
    expect(screen.getByRole('combobox')).toHaveValue('/');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const notes = screen.getByRole('textbox', { name: 'Notes' });
    await user.click(notes);
    await user.keyboard(`{${mod}>}k{/${mod}}`);
    await user.keyboard('/');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(notes).toHaveValue('/');
  });

  it('moves with the arrow keys and opens the active page with Enter', async () => {
    fakeApi();
    const user = userEvent.setup();
    renderPalette();
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const box = await screen.findByRole('combobox');
    await user.keyboard('{ArrowDown}{ArrowDown}');
    const options = screen.getAllByRole('option');
    expect(box).toHaveAttribute('aria-activedescendant', options[2]!.id);
    expect(options[2]).toHaveTextContent('Live matches');
    await user.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}');
    expect(box).toHaveAttribute('aria-activedescendant', options[options.length - 1]!.id);

    await user.clear(box);
    await user.type(box, 'my bets');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/bets'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: 'Search' })).toHaveFocus();
  });

  it('opens a single setting on its Settings page', async () => {
    fakeApi();
    const user = userEvent.setup();
    renderPalette();
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await user.type(await screen.findByRole('combobox'), 'background');
    const group = screen.getByRole('group', { name: 'Settings' });
    await user.click(within(group).getAllByRole('option')[0]!);
    await waitFor(() => expect(screen.getByTestId('where').textContent).toMatch(/^\/settings\/appearance\/.+#leaf-/));
  });

  it('says so when nothing matches', async () => {
    fakeApi();
    const user = userEvent.setup();
    renderPalette();
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await user.type(await screen.findByRole('combobox'), 'zzqqx');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText(/Nothing matches “zzqqx”/)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('No results');
    expect(screen.getByRole('combobox')).not.toHaveAttribute('aria-activedescendant');
  });

  it('sets motion to reduced with one PATCH of appearance only, and says Saved with Undo', async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    const { qc } = renderPalette();
    await waitFor(() => expect(qc.getQueryData(['settings'])).toBeDefined());
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await user.type(await screen.findByRole('combobox'), 'motion reduced');
    const option = screen.getByRole('option', { name: /Motion: reduced/ });
    expect(option).not.toHaveAttribute('aria-disabled');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(api.patches).toEqual([{ appearance: { motion: 'REDUCED' } }]));
    expect(await screen.findByText('Saved: Motion')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('keeps Tab inside the dialog (the field and Close)', async () => {
    fakeApi();
    const user = userEvent.setup();
    renderPalette();
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const box = await screen.findByRole('combobox');
    const dialog = screen.getByRole('dialog');
    await user.tab();
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.tab();
    expect(box).toHaveFocus();
    await user.tab({ shift: true });
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus();
  });

  it('on phones there is no top bar trigger; More has Search and focus goes back to More', async () => {
    fakeApi();
    const user = userEvent.setup();
    renderPalette({ width: 390 });
    expect(screen.queryByRole('button', { name: 'Search' })).toBeNull();
    const more = screen.getByRole('button', { name: 'More' });
    await user.click(more);
    const sheet = await screen.findByRole('dialog', { name: 'More' });
    await user.click(within(sheet).getByRole('button', { name: /Search/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Search and go to' });
    expect(within(dialog).getByRole('combobox')).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Search and go to' })).toBeNull());
    await waitFor(() => expect(more).toHaveFocus());
  });

  it('does not open over another modal (for example the ACCEPT BET sheet)', async () => {
    fakeApi();
    renderPalette();
    const sheet = document.createElement('div');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    document.body.append(sheet);
    const mod = isApplePlatform() ? { metaKey: true } : { ctrlKey: true };
    act(() => {
      fireEvent.keyDown(document.body, { key: 'k', ...mod });
    });
    expect(screen.queryByRole('dialog', { name: 'Search and go to' })).toBeNull();
    sheet.remove();
  });
});
