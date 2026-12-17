import { useCallback, useSyncExternalStore } from 'react';
import { FILE_NAMES, RELEASE_REPO, RELEASE_TAG } from './release';
import { detectPlatform, isMobile, runningAs, type NavigatorLike, type Platform } from './platform';

/**
 * The one-click desktop download in the top bar. It links straight to the fixed file names that
 * .github/workflows/desktop.yml publishes to the public release "desktop-latest", so it needs no
 * GitHub API call (and works under the app's Content Security Policy). Once clicked in this browser it
 * is gone for good; the Get the app page keeps every download.
 */

export type DesktopSystem = 'mac' | 'windows' | 'linux';

const BASE = `https://github.com/${RELEASE_REPO}/releases/download/${RELEASE_TAG}/`;

export interface DirectDownload {
  system: DesktopSystem;
  /** Plain name for labels: "Mac", "Windows", "Linux". */
  name: string;
  fileName: string;
  url: string;
}

function entry(system: DesktopSystem, name: string, fileName: string): DirectDownload {
  return { system, name, fileName, url: BASE + fileName };
}

/** Apple silicon and Intel Macs both get the universal DMG. */
export const DIRECT_DOWNLOADS: Record<DesktopSystem, DirectDownload> = {
  mac: entry('mac', 'Mac', FILE_NAMES['mac-dmg']),
  windows: entry('windows', 'Windows', FILE_NAMES['windows-exe']),
  linux: entry('linux', 'Linux', FILE_NAMES['linux-appimage']),
};

/** The download for this computer, or null for phones, tablets, Chromebooks and unknown systems. */
export function directDownloadFor(platform: Platform): DirectDownload | null {
  return platform === 'mac' || platform === 'windows' || platform === 'linux' ? DIRECT_DOWNLOADS[platform] : null;
}

/**
 * True inside the bet-ai desktop app. The shell sets __BETAI_DESKTOP__ (apps/desktop/src-tauri/src/main.rs);
 * the Tauri globals and a "Tauri" user agent are checked too, in case a build leaves the flag out.
 */
export function isDesktopShell(win: Window = window): boolean {
  const w = win as Window & { __TAURI_INTERNALS__?: unknown; __TAURI__?: unknown };
  if (w.__BETAI_DESKTOP__ || w.__TAURI_INTERNALS__ || w.__TAURI__) return true;
  return /\bTauri\b/i.test(win.navigator?.userAgent ?? '');
}

/** Versioned, per browser. Bump the version to show the button again to everyone (for a new major app). */
export const DOWNLOADED_KEY = 'betai.desktopDownload.clicked.v1';

const listeners = new Set<() => void>();

export function readDownloaded(): boolean {
  try {
    return globalThis.localStorage?.getItem(DOWNLOADED_KEY) != null;
  } catch {
    return false;
  }
}

/** Remembers the click in this browser. Storage blocked: hidden for this visit only. */
let hiddenThisVisit = false;
export function markDownloaded(now: Date = new Date()): void {
  try {
    if (!globalThis.localStorage) throw new Error('no storage');
    globalThis.localStorage.setItem(DOWNLOADED_KEY, now.toISOString());
  } catch {
    // Private mode or full storage: hidden for the rest of this visit only.
    hiddenThisVisit = true;
  }
  listeners.forEach((l) => l());
}

function isDownloaded(): boolean {
  return hiddenThisVisit || readDownloaded();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === DOWNLOADED_KEY) listener();
  };
  globalThis.addEventListener?.('storage', onStorage);
  return () => {
    listeners.delete(listener);
    globalThis.removeEventListener?.('storage', onStorage);
  };
}

/** Whether this browser has already downloaded the app, kept in step across tabs and components. */
export function useDownloaded(): [boolean, () => void] {
  const downloaded = useSyncExternalStore(subscribe, isDownloaded, () => false);
  const mark = useCallback(() => markDownloaded(), []);
  return [downloaded, mark];
}

export interface VisibilityInput {
  platform: Platform;
  mode: 'desktop-app' | 'installed' | 'browser';
  desktopShell: boolean;
  downloaded: boolean;
}

/**
 * The top bar download shows only in a browser tab on a Mac, Windows or Linux computer that has not
 * downloaded it yet. Never inside the desktop app, never in an installed web app, never on a phone or
 * tablet (they keep Get the app in More), never when the system is unknown.
 */
export function shouldShowDownload({ platform, mode, desktopShell, downloaded }: VisibilityInput): boolean {
  if (downloaded || desktopShell || mode !== 'browser') return false;
  if (isMobile(platform)) return false;
  return directDownloadFor(platform) !== null;
}

/** Everything the top bar needs, read once per mount. */
export function detectDownloadContext(nav: NavigatorLike = navigator, win: Window = window) {
  const platform = detectPlatform(nav);
  return { platform, mode: runningAs(win), desktopShell: isDesktopShell(win), download: directDownloadFor(platform) };
}
