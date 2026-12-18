import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DIRECT_DOWNLOADS,
  DOWNLOADED_KEY,
  detectDownloadContext,
  directDownloadFor,
  isDesktopShell,
  markDownloaded,
  readDownloaded,
  shouldShowDownload,
} from './directDownload';
import type { NavigatorLike } from './platform';

const BASE = 'https://github.com/Lamo2real/bet-ai/releases/download/desktop-latest/';
const UA = {
  macIntel: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  linux: 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
  ipadDesktopMode: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
  chromebook: 'Mozilla/5.0 (X11; CrOS x86_64 16093.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  unknown: 'SomeBrowser/1.0',
};

function fakeWindow(extra: Record<string, unknown> = {}, ua = UA.macIntel): Window {
  return { navigator: { userAgent: ua }, matchMedia: () => ({ matches: false }), ...extra } as unknown as Window;
}

describe('the fixed download links', () => {
  it('point at the public desktop-latest release with the published file names', () => {
    expect(DIRECT_DOWNLOADS.mac.url).toBe(`${BASE}bet-ai-mac-universal.dmg`);
    expect(DIRECT_DOWNLOADS.windows.url).toBe(`${BASE}bet-ai-windows-x64-setup.exe`);
    expect(DIRECT_DOWNLOADS.linux.url).toBe(`${BASE}bet-ai-linux-x86_64.AppImage`);
  });

  it.each([
    ['Intel Mac', { userAgent: UA.macIntel }, 'mac'],
    // Chrome on Apple silicon still says "Intel Mac OS X"; the platform hint says macOS. Both get the universal DMG.
    ['Apple silicon Mac (hint)', { userAgent: UA.macIntel, userAgentData: { platform: 'macOS' } }, 'mac'],
    ['Windows', { userAgent: UA.windows }, 'windows'],
    ['Windows (hint)', { userAgent: UA.windows, userAgentData: { platform: 'Windows' } }, 'windows'],
    ['Linux', { userAgent: UA.linux }, 'linux'],
  ] as [string, NavigatorLike, string][])('%s gets its own installer', (_name, nav, system) => {
    const ctx = detectDownloadContext(nav, fakeWindow());
    expect(ctx.download?.system).toBe(system);
  });

  it.each([
    ['iPhone', { userAgent: UA.iphone }],
    ['Android', { userAgent: UA.android }],
    ['iPad in desktop mode', { userAgent: UA.ipadDesktopMode, maxTouchPoints: 5 }],
    ['Chromebook', { userAgent: UA.chromebook }],
    ['unknown system', { userAgent: UA.unknown }],
  ] as [string, NavigatorLike][])('%s gets no direct download', (_name, nav) => {
    expect(detectDownloadContext(nav, fakeWindow()).download).toBeNull();
  });

  it('has nothing for phones, tablets and unknown systems', () => {
    for (const p of ['iphone', 'ipad', 'android', 'chromeos', 'unknown'] as const) expect(directDownloadFor(p)).toBeNull();
  });
});

describe('isDesktopShell', () => {
  it('is true with the Edgeline flag, the Tauri globals or a Tauri user agent', () => {
    expect(isDesktopShell(fakeWindow({ __BETAI_DESKTOP__: { version: '0.2.0', appUrl: 'x' } }))).toBe(true);
    expect(isDesktopShell(fakeWindow({ __TAURI_INTERNALS__: {} }))).toBe(true);
    expect(isDesktopShell(fakeWindow({ __TAURI__: {} }))).toBe(true);
    expect(isDesktopShell(fakeWindow({}, `${UA.macIntel} Tauri/2.0`))).toBe(true);
  });
  it('is false in a plain browser tab', () => {
    expect(isDesktopShell(fakeWindow())).toBe(false);
  });
});

describe('shouldShowDownload', () => {
  const base = { platform: 'mac', mode: 'browser', desktopShell: false, downloaded: false } as const;
  it('shows in a browser tab on a Mac, Windows or Linux computer', () => {
    for (const platform of ['mac', 'windows', 'linux'] as const) expect(shouldShowDownload({ ...base, platform })).toBe(true);
  });
  it('hides once downloaded', () => expect(shouldShowDownload({ ...base, downloaded: true })).toBe(false));
  it('hides inside the desktop app and in an installed web app', () => {
    expect(shouldShowDownload({ ...base, desktopShell: true })).toBe(false);
    expect(shouldShowDownload({ ...base, mode: 'desktop-app' })).toBe(false);
    expect(shouldShowDownload({ ...base, mode: 'installed' })).toBe(false);
  });
  it('hides on phones, tablets, Chromebooks and unknown systems', () => {
    for (const platform of ['iphone', 'ipad', 'android', 'chromeos', 'unknown'] as const) {
      expect(shouldShowDownload({ ...base, platform })).toBe(false);
    }
  });
});

describe('the remembered click', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('is stored under a versioned key in this browser', () => {
    expect(DOWNLOADED_KEY).toMatch(/\.v\d+$/);
    expect(readDownloaded()).toBe(false);
    markDownloaded(new Date('2026-12-17T10:00:00Z'));
    expect(localStorage.getItem(DOWNLOADED_KEY)).toBe('2026-12-17T10:00:00.000Z');
    expect(readDownloaded()).toBe(true);
  });

  it('never throws when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => markDownloaded()).not.toThrow();
    expect(readDownloaded()).toBe(false);
  });
});
