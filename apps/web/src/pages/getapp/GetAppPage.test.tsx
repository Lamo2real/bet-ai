import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import GetAppPage from './GetAppPage';
import { GetAppPrompt } from './GetAppPrompt';
import { watchPhoneApp } from './phoneApp';
import { FILE_NAMES, RELEASE_API, RELEASE_PAGE } from './release';

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';

function setUserAgent(ua: string, touch = 0) {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(ua);
  Object.defineProperty(window.navigator, 'maxTouchPoints', { configurable: true, get: () => touch });
}

/** GitHub answers with these release files; every other request stays pending. */
function stubRelease(names: string[] | 'unreachable' | 'none', title = 'bet-ai desktop apps 0.1.0') {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request | string) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === RELEASE_API) {
        if (names === 'unreachable') throw new TypeError('Failed to fetch');
        if (names === 'none') return new Response('{"message":"Not Found"}', { status: 404 });
        return new Response(
          JSON.stringify({ name: title, published_at: '2026-12-16T21:00:00Z', assets: names.map((name) => ({ name, size: 9 * 1024 * 1024, state: 'uploaded' })) }),
          { status: 200 },
        );
      }
      return new Promise<Response>(() => {});
    }),
  );
}

function renderPage(node = <GetAppPage />) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete window.__BETAI_DESKTOP__;
});

describe('Get the app', () => {
  it('on a Mac: one Download for Mac button with the stable DMG link, and the first-open steps', async () => {
    setUserAgent(MAC);
    stubRelease([FILE_NAMES['mac-dmg'], FILE_NAMES['windows-exe'], 'latest.json']);
    renderPage();
    const button = await screen.findByRole('link', { name: 'Download for Mac' });
    expect(button).toHaveAttribute('href', `https://github.com/Lamo2real/bet-ai/releases/download/desktop-latest/${FILE_NAMES['mac-dmg']}`);
    expect(screen.getByRole('heading', { name: 'Edgeline for Mac' })).toBeInTheDocument();
    expect(screen.getByText(/System Settings, then Privacy & Security/)).toBeInTheDocument();
    const primary = screen.getByRole('heading', { name: 'Edgeline for Mac' }).closest('section')!;
    expect(within(primary).getByText(/9\.0 MB/)).toBeInTheDocument();
    expect(screen.getByText('Last updated 16 December 2026.')).toBeInTheDocument();
    // Safari on a Mac: Add to Dock.
    expect(screen.getByText(/File, then Add to Dock/)).toBeInTheDocument();
  });

  it('a file that is not published shows Coming soon and no link', async () => {
    setUserAgent(WINDOWS);
    stubRelease([FILE_NAMES['mac-dmg']]);
    renderPage();
    const primary = screen.getByRole('heading', { name: 'Edgeline for Windows' }).closest('section')!;
    expect(await within(primary).findAllByText('Coming soon')).toHaveLength(2);
    // Each missing file is named in full, never a fragment like "for Windows".
    expect(within(primary).getByText('Windows installer')).toBeInTheDocument();
    expect(within(primary).getByText('Windows installer for workplaces (MSI)')).toBeInTheDocument();
    expect(within(primary).queryByRole('link')).toBeNull();
    expect(screen.getByText(/More info/)).toBeInTheDocument();
  });

  it('nothing published yet (404): every system says Coming soon, no broken links', async () => {
    setUserAgent(LINUX);
    stubRelease('none');
    renderPage();
    const primary = screen.getByRole('heading', { name: 'Edgeline for Linux' }).closest('section')!;
    expect(await within(primary).findAllByText('Coming soon')).toHaveLength(2);
    for (const link of screen.queryAllByRole('link')) {
      expect(link.getAttribute('href')).not.toContain('/releases/download/');
    }
  });

  it('when GitHub cannot be reached, the main installers still link straight to the fixed files', async () => {
    setUserAgent(MAC);
    stubRelease('unreachable');
    renderPage();
    const primary = screen.getByRole('heading', { name: 'Edgeline for Mac' }).closest('section')!;
    const link = await within(primary).findByRole('link', { name: 'Download for Mac' });
    expect(link).toHaveAttribute('href', `https://github.com/Lamo2real/bet-ai/releases/download/desktop-latest/${FILE_NAMES['mac-dmg']}`);
    expect(screen.getByText(/could not check GitHub just now/)).toBeInTheDocument();
  });

  it('when GitHub cannot be reached, files without a fixed link open the release page', async () => {
    setUserAgent(WINDOWS);
    stubRelease('unreachable');
    renderPage();
    const primary = screen.getByRole('heading', { name: 'Edgeline for Windows' }).closest('section')!;
    expect(await within(primary).findByRole('link', { name: 'Download for Windows' })).toHaveAttribute(
      'href',
      `https://github.com/Lamo2real/bet-ai/releases/download/desktop-latest/${FILE_NAMES['windows-exe']}`,
    );
    expect(within(primary).getByRole('link', { name: /^Windows installer for workplaces \(MSI\) on GitHub/ })).toHaveAttribute('href', RELEASE_PAGE);
  });

  it('on an iPhone: numbered steps, no download button', async () => {
    setUserAgent(IPHONE, 5);
    stubRelease([FILE_NAMES['mac-dmg']]);
    renderPage();
    expect(screen.getByRole('heading', { name: 'Put Edgeline on your iPhone' })).toBeInTheDocument();
    const primary = screen.getByRole('heading', { name: 'Put Edgeline on your iPhone' }).closest('section')!;
    expect(within(primary).getAllByRole('listitem').map((li) => li.querySelector('.phone-step__title')?.textContent)).toEqual([
      'Tap the three dots in Safari',
      'Tap Share',
      'Tap Add to Home Screen',
      'Tap Add',
      'Open Edgeline from its new icon',
    ]);
    expect(within(primary).queryByRole('link')).toBeNull();
    // The Home Screen steps are the browser install on a phone: no second, contradicting section.
    expect(screen.queryByRole('heading', { name: 'Install from your browser' })).toBeNull();
  });

  it('always lists the other systems', async () => {
    setUserAgent(MAC);
    stubRelease([FILE_NAMES['windows-exe']]);
    renderPage();
    const other = screen.getByRole('heading', { name: 'Other systems' }).closest('section')!;
    for (const name of ['Windows', 'Linux', 'iPhone and iPad', 'Android']) {
      expect(within(other).getByRole('button', { name })).toBeInTheDocument();
    }
    expect(within(other).queryByRole('button', { name: 'Mac' })).toBeNull();
    await userEvent.click(within(other).getByRole('button', { name: 'Windows' }));
    expect(await within(other).findByRole('link', { name: 'Download for Windows' })).toBeInTheDocument();
  });

  it('inside an older desktop app it says a new version is out, with the download', async () => {
    setUserAgent(MAC);
    stubRelease([FILE_NAMES['mac-dmg']], 'bet-ai desktop apps 0.2.0');
    window.__BETAI_DESKTOP__ = { version: '0.1.0', appUrl: 'https://app.example.test' };
    renderPage();
    expect(await screen.findByText('A new version of the app is available')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download for Mac' })).toBeInTheDocument();
  });

  it('on an iPhone in Chrome it gives the Chrome Share steps', () => {
    setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1');
    stubRelease([]);
    renderPage();
    expect(screen.getByText(/pointing up, to the right of the address bar/)).toBeInTheDocument();
  });

  it('inside the desktop app it says so', () => {
    setUserAgent(MAC);
    stubRelease([]);
    window.__BETAI_DESKTOP__ = { version: '0.1.0', appUrl: 'https://app.example.test' };
    renderPage();
    expect(screen.getByText('You are already using the Edgeline app, version 0.1.0.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Install from your browser' })).toBeNull();
  });
});

describe('once the app is on the phone', () => {
  it('the guide goes away when the person says it is there, and can come back', async () => {
    setUserAgent(IPHONE, 5);
    stubRelease([]);
    renderPage(
      <>
        <GetAppPrompt />
        <GetAppPage />
      </>,
    );
    expect(screen.getByRole('link', { name: 'Show me how' })).toHaveAttribute('href', '/get-app');
    await userEvent.click(screen.getByRole('button', { name: "It's on my phone" }));
    expect(screen.queryByRole('link', { name: 'Show me how' })).toBeNull();
    expect(screen.queryByText('Tap Share')).toBeNull();
    expect(screen.getByText(/Edgeline is on your phone/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show the steps again' }));
    expect(screen.getByText('Tap Share')).toBeInTheDocument();
  });

  it('the browser saying so is enough', async () => {
    setUserAgent(IPHONE, 5);
    stubRelease([]);
    watchPhoneApp();
    renderPage(<GetAppPrompt />);
    expect(screen.getByRole('link', { name: 'Show me how' })).toBeInTheDocument();
    act(() => void window.dispatchEvent(new Event('appinstalled')));
    expect(screen.queryByRole('link', { name: 'Show me how' })).toBeNull();
  });

  it('a browser that cannot add it says which one can, with the address to copy', () => {
    setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 400.0', 5);
    stubRelease([]);
    renderPage();
    expect(screen.getByText('Open Safari')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: "It's on my phone" })).toBeNull();
  });
});

describe('the quiet prompt on Home', () => {
  it('links to Get the app and stays hidden once closed', async () => {
    // A Chromebook has no top bar download, so the tip is the one prompt there.
    setUserAgent('Mozilla/5.0 (X11; CrOS x86_64 16181.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36');
    const { unmount } = renderPage(<GetAppPrompt />);
    expect(screen.getByRole('link', { name: 'Get the app' })).toHaveAttribute('href', '/get-app');
    await userEvent.click(screen.getByRole('button', { name: 'Hide this tip' }));
    expect(screen.queryByRole('link', { name: 'Get the app' })).toBeNull();
    unmount();
    renderPage(<GetAppPrompt />);
    expect(screen.queryByRole('link', { name: 'Get the app' })).toBeNull();
  });

  it('on a Mac it stays away while the top bar offers the download, and comes back if the file is missing', async () => {
    setUserAgent(MAC);
    stubRelease([FILE_NAMES['mac-dmg']]);
    const first = renderPage(<GetAppPrompt />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('complementary', { name: 'Get the app' })).toBeNull();
    first.unmount();
    sessionStorage.clear();
    stubRelease([FILE_NAMES['windows-exe']]);
    renderPage(<GetAppPrompt />);
    expect(await screen.findByRole('complementary', { name: 'Get the app' })).toBeInTheDocument();
  });

  it('is not shown inside an up to date desktop app', async () => {
    setUserAgent(MAC);
    stubRelease([FILE_NAMES['mac-dmg']], 'bet-ai desktop apps 0.1.0');
    window.__BETAI_DESKTOP__ = { version: '0.1.0', appUrl: 'https://app.example.test' };
    renderPage(<GetAppPrompt />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('complementary', { name: 'Get the app' })).toBeNull();
  });

  it('inside an older desktop app it points to the new version until closed', async () => {
    setUserAgent(MAC);
    stubRelease([FILE_NAMES['mac-dmg']], 'bet-ai desktop apps 0.2.0');
    window.__BETAI_DESKTOP__ = { version: '0.1.0', appUrl: 'https://app.example.test' };
    renderPage(<GetAppPrompt />);
    expect(await screen.findByRole('link', { name: 'Get version 0.2.0' })).toHaveAttribute('href', '/get-app');
    await userEvent.click(screen.getByRole('button', { name: 'Hide this tip' }));
    expect(screen.queryByRole('link', { name: 'Get version 0.2.0' })).toBeNull();
  });
});
