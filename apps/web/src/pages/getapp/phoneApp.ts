import { useSyncExternalStore } from 'react';
import { detectPlatform, isMobile, runningAs, type NavigatorLike } from './platform';

/**
 * Is Edgeline already on this phone or tablet? Then nothing offers it any more.
 *
 * Known for sure when the app runs from its icon, or when the browser says it was installed (Chrome on
 * Android). Safari never tells a website that it was added to the Home Screen, and the app on the Home
 * Screen has its own storage, so there the person says so with "It's on my phone" (PhoneGuide.tsx).
 */
export const PHONE_APP_KEY = 'bet-ai:phone-app';

const listeners = new Set<() => void>();
/** The answer while storage is blocked: it lasts until the page closes. */
let unsaved: boolean | null = null;

export function hasPhoneApp(): boolean {
  if (unsaved !== null) return unsaved;
  try {
    return localStorage.getItem(PHONE_APP_KEY) === '1';
  } catch {
    return false;
  }
}

export function setPhoneApp(has: boolean): void {
  try {
    if (has) localStorage.setItem(PHONE_APP_KEY, '1');
    else localStorage.removeItem(PHONE_APP_KEY);
    unsaved = null;
  } catch {
    unsaved = has;
  }
  listeners.forEach((l) => l());
}

/** main.tsx calls this once, before the first screen. */
export function watchPhoneApp(win: Window = window): void {
  if (runningAs(win) === 'installed') setPhoneApp(true);
  win.addEventListener('appinstalled', () => setPhoneApp(true));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function usePhoneApp(): boolean {
  return useSyncExternalStore(subscribe, hasPhoneApp);
}

/** Phone or tablet, opened from its icon on the Home Screen. */
export function isPhoneAppOpen(): boolean {
  return isMobile(detectPlatform(navigator)) && runningAs() === 'installed';
}

/** Whether the menus offer Get the app. Computers always do: the page also has their updates. */
export function useOffersApp(): boolean {
  const has = usePhoneApp();
  return !isMobile(detectPlatform(navigator)) || !(has || runningAs() === 'installed');
}

export type GuideKind =
  | 'iphone-safari'
  | 'ipad-safari'
  | 'ios-chrome'
  | 'ios-other'
  | 'android-chrome'
  | 'android-samsung'
  | 'android-firefox'
  | 'android-other';

/**
 * Which steps fit this phone and browser. A browser whose menus we do not know, or a page opened inside
 * another app (Instagram, a mail app), gets "open it in Safari / Chrome first", never a wrong step.
 */
export function guideFor(nav: NavigatorLike): GuideKind {
  const ua = nav.userAgent;
  if (detectPlatform(nav) === 'android') {
    if (/; wv\)|FBAN|FBAV|Instagram|EdgA\/|OPR\/|DuckDuckGo/.test(ua)) return 'android-other';
    if (/SamsungBrowser\//.test(ua)) return 'android-samsung';
    if (/Firefox\//.test(ua)) return 'android-firefox';
    return /Chrome\//.test(ua) ? 'android-chrome' : 'android-other';
  }
  if (/CriOS\//.test(ua)) return 'ios-chrome';
  // Safari itself says Version/ and Safari/. Other iOS browsers add their own name, in-app pages have neither.
  const safari = /Version\/.*Safari\//.test(ua) && !/FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|GSA\/|FBAN|FBAV|Instagram/.test(ua);
  if (!safari) return 'ios-other';
  return detectPlatform(nav) === 'ipad' ? 'ipad-safari' : 'iphone-safari';
}
