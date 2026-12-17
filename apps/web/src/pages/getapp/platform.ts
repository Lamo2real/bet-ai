/**
 * Which computer or phone is this, and how is bet-ai open on it? Used only to pick the first download
 * button on the Get the app page. Every system is always listed too, so a wrong guess costs one scroll.
 */

export type Platform = 'mac' | 'windows' | 'linux' | 'iphone' | 'ipad' | 'android' | 'chromeos' | 'unknown';
export type Browser = 'safari' | 'chromium' | 'firefox' | 'other';

/** The parts of `navigator` we read. A plain object in tests. */
export interface NavigatorLike {
  userAgent: string;
  maxTouchPoints?: number;
  userAgentData?: { platform?: string; mobile?: boolean; brands?: { brand: string }[] };
}

/** `navigator.userAgentData.platform` first (Chrome and Edge), then the user agent string. */
export function detectPlatform(nav: NavigatorLike): Platform {
  const hint = nav.userAgentData?.platform?.toLowerCase() ?? '';
  if (hint) {
    if (hint === 'macos') return 'mac';
    if (hint === 'windows') return 'windows';
    if (hint === 'android') return 'android';
    if (hint === 'chrome os' || hint === 'chromeos') return 'chromeos';
    if (hint === 'ios') return 'iphone';
    if (hint === 'linux') return 'linux';
  }
  const ua = nav.userAgent;
  if (/iPhone|iPod/.test(ua)) return 'iphone';
  if (/iPad/.test(ua)) return 'ipad';
  if (/Android/.test(ua)) return 'android';
  if (/CrOS/.test(ua)) return 'chromeos';
  if (/Macintosh|Mac OS X/.test(ua)) {
    // iPadOS Safari says "Macintosh" by default. A Mac has no touch screen.
    return (nav.maxTouchPoints ?? 0) > 1 ? 'ipad' : 'mac';
  }
  if (/Windows/.test(ua)) return 'windows';
  if (/Linux|X11/.test(ua)) return 'linux';
  return 'unknown';
}

export function detectBrowser(nav: NavigatorLike): Browser {
  const ua = nav.userAgent;
  if (/Firefox\/|FxiOS/.test(ua)) return 'firefox';
  if (/Edg\/|Chrome\/|Chromium\/|CriOS|EdgiOS/.test(ua)) return 'chromium';
  if (/Safari\//.test(ua)) return 'safari';
  return 'other';
}

/** Chrome on an iPhone or iPad (it can Add to Home Screen from its own Share menu on iOS 16.4 or newer). */
export function isIosChrome(nav: NavigatorLike): boolean {
  return /CriOS/.test(nav.userAgent);
}

/** Phones and tablets get the Add to Home Screen steps: there is no store app. */
export function isMobile(p: Platform): boolean {
  return p === 'iphone' || p === 'ipad' || p === 'android';
}

/** Set by the bet-ai desktop app (apps/desktop/src-tauri/src/main.rs). */
declare global {
  interface Window {
    __BETAI_DESKTOP__?: { version: string; appUrl: string };
  }
}

/** How bet-ai is open right now: in the desktop app, as an installed web app, or in a browser tab. */
export function runningAs(win: Window = window): 'desktop-app' | 'installed' | 'browser' {
  if (win.__BETAI_DESKTOP__) return 'desktop-app';
  const standalone =
    (typeof win.matchMedia === 'function' && win.matchMedia('(display-mode: standalone)').matches) ||
    (win.navigator as Navigator & { standalone?: boolean }).standalone === true;
  return standalone ? 'installed' : 'browser';
}
