import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../../components/ui/Toast';
import { DownloadAppButton, MEDIUM_DOWNLOAD_QUERY, WIDE_DOWNLOAD_QUERY } from './DownloadAppButton';
import { DOWNLOADED_KEY } from './directDownload';
import { RELEASE_API } from './release';

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';

function setUserAgent(ua: string) {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(ua);
}

function setWidth(size: 'wide' | 'medium' | 'compact') {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: (query === WIDE_DOWNLOAD_QUERY && size === 'wide') || (query === MEDIUM_DOWNLOAD_QUERY && size !== 'compact'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

/** GitHub's release file list: these names, unreachable, or (default) never answering. */
function stubRelease(names: string[] | 'unreachable' | 'pending' = 'pending') {
  const fetchMock = vi.fn(async (input: Request | string) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url === RELEASE_API && names === 'unreachable') throw new TypeError('Failed to fetch');
    if (url === RELEASE_API && Array.isArray(names)) {
      return new Response(JSON.stringify({ name: 'bet-ai desktop apps 0.2.0', assets: names.map((name) => ({ name, size: 1, state: 'uploaded' })) }), { status: 200 });
    }
    return new Promise<Response>(() => {});
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function renderButton() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ToastProvider>
          <DownloadAppButton />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

// jsdom cannot follow a link to another site: stop the click's navigation, keep the handlers.
function clickWithoutLeaving(el: HTMLElement) {
  el.addEventListener('click', (e) => e.preventDefault(), { once: true });
  fireEvent.click(el);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setWidth('wide');
  stubRelease();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (window as { __BETAI_DESKTOP__?: unknown }).__BETAI_DESKTOP__;
});

describe('DownloadAppButton', () => {
  it('on a Mac: "Download for Mac" straight to the universal DMG', () => {
    setUserAgent(MAC);
    renderButton();
    const link = screen.getByRole('link', { name: 'Download for Mac' });
    expect(link).toHaveAttribute('href', 'https://github.com/Lamo2real/bet-ai/releases/download/desktop-latest/bet-ai-mac-universal.dmg');
    expect(link).toHaveAttribute('download', 'bet-ai-mac-universal.dmg');
  });

  it('wide: the label is on the button', () => {
    setUserAgent(WINDOWS);
    renderButton();
    const link = screen.getByRole('link', { name: 'Download for Windows' });
    expect(link).toHaveClass('dl-app--wide');
    expect(screen.getByText('Download for Windows')).toHaveClass('dl-app__label');
  });

  it('from 1024 px: "Download" on the button, the system name still read out', () => {
    setWidth('medium');
    setUserAgent(MAC);
    renderButton();
    const link = screen.getByRole('link', { name: 'Download for Mac' });
    expect(link).toHaveClass('dl-app--medium');
    expect(screen.getByText('for Mac')).toHaveClass('visually-hidden');
  });

  it('below 1024 px: a round icon with the same name', () => {
    setWidth('compact');
    setUserAgent(WINDOWS);
    renderButton();
    const link = screen.getByRole('link', { name: 'Download for Windows' });
    expect(link).toHaveClass('dl-app--compact');
    expect(screen.getByText('Download for Windows')).toHaveClass('visually-hidden');
  });

  it('goes away after one click, remembers it, and says what happens next', () => {
    setUserAgent(MAC);
    renderButton();
    clickWithoutLeaving(screen.getByRole('link', { name: 'Download for Mac' }));
    expect(screen.queryByRole('link', { name: 'Download for Mac' })).toBeNull();
    expect(localStorage.getItem(DOWNLOADED_KEY)).not.toBeNull();
    expect(screen.getByText('Open the file to install Edgeline.')).toBeInTheDocument();
    expect(screen.getByText('The first time, macOS asks you to allow it in Privacy & Security.')).toBeInTheDocument();
    expect(screen.getByText('Download started')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Install steps' })).toBeInTheDocument();
  });

  it('stays gone on the next visit', () => {
    setUserAgent(MAC);
    localStorage.setItem(DOWNLOADED_KEY, '2026-12-17T10:00:00.000Z');
    renderButton();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('never shows on an iPhone', () => {
    setUserAgent(IPHONE);
    renderButton();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('never shows inside the desktop app', () => {
    setUserAgent(MAC);
    (window as { __BETAI_DESKTOP__?: unknown }).__BETAI_DESKTOP__ = { version: '0.2.0', appUrl: 'https://example.test' };
    renderButton();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('a middle click counts as a download too', () => {
    setUserAgent(MAC);
    renderButton();
    fireEvent(screen.getByRole('link', { name: 'Download for Mac' }), new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    expect(localStorage.getItem(DOWNLOADED_KEY)).not.toBeNull();
  });

  it('a mouse click keeps the empty place until the pointer leaves', () => {
    setUserAgent(MAC);
    const { container } = renderButton();
    const link = screen.getByRole('link', { name: 'Download for Mac' });
    link.addEventListener('click', (e) => e.preventDefault(), { once: true });
    fireEvent.click(link, { detail: 1 });
    const gone = container.querySelector('.dl-app--gone');
    expect(gone).not.toBeNull();
    expect(gone).toHaveAttribute('aria-hidden', 'true');
    fireEvent.pointerLeave(gone as Element);
    expect(container.querySelector('.dl-app--gone')).toBeNull();
  });

  it('hides when GitHub lists the release without this file, and sends no one to a missing file', async () => {
    setUserAgent(MAC);
    stubRelease(['bet-ai-windows-x64-setup.exe', 'bet-ai-linux-x86_64.AppImage']);
    renderButton();
    await waitFor(() => expect(screen.queryByRole('link')).toBeNull());
    expect(localStorage.getItem(DOWNLOADED_KEY)).toBeNull();
  });

  it('stays when the file is listed, or when GitHub cannot be read', async () => {
    setUserAgent(MAC);
    const listed = stubRelease(['bet-ai-mac-universal.dmg']);
    const first = renderButton();
    await waitFor(() => expect(listed).toHaveBeenCalled());
    expect(screen.getByRole('link', { name: 'Download for Mac' })).toBeInTheDocument();
    first.unmount();
    sessionStorage.clear();
    const down = stubRelease('unreachable');
    renderButton();
    await waitFor(() => expect(down).toHaveBeenCalled());
    expect(screen.getByRole('link', { name: 'Download for Mac' })).toBeInTheDocument();
  });

  it('asks GitHub nothing where it never shows', () => {
    setUserAgent(IPHONE);
    const fetchMock = stubRelease();
    renderButton();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
