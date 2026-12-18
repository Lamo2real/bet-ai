import { describe, expect, it } from 'vitest';
import { detectBrowser, detectPlatform, isMobile, runningAs } from './platform';

const UA = {
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
  macChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  winEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
  winArmFirefox: 'Mozilla/5.0 (Windows NT 10.0; ARM64; rv:146.0) Gecko/20100101 Firefox/146.0',
  linuxFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
  chromebook: 'Mozilla/5.0 (X11; CrOS x86_64 16000.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
};

describe('which system is this', () => {
  it.each([
    ['Mac Safari', { userAgent: UA.macSafari, maxTouchPoints: 0 }, 'mac'],
    ['Mac Chrome', { userAgent: UA.macChrome, maxTouchPoints: 0 }, 'mac'],
    ['Windows Edge', { userAgent: UA.winEdge }, 'windows'],
    ['Windows on ARM, Firefox', { userAgent: UA.winArmFirefox }, 'windows'],
    ['Linux Firefox', { userAgent: UA.linuxFirefox }, 'linux'],
    ['iPhone', { userAgent: UA.iphone, maxTouchPoints: 5 }, 'iphone'],
    ['iPhone Chrome', { userAgent: UA.iphoneChrome, maxTouchPoints: 5 }, 'iphone'],
    ['iPad that says Macintosh', { userAgent: UA.macSafari, maxTouchPoints: 5 }, 'ipad'],
    ['Android', { userAgent: UA.android, maxTouchPoints: 5 }, 'android'],
    ['Chromebook', { userAgent: UA.chromebook }, 'chromeos'],
    ['nothing known', { userAgent: 'curl/8' }, 'unknown'],
  ])('%s', (_name, nav, expected) => {
    expect(detectPlatform(nav)).toBe(expected);
  });

  it('prefers the client hint over the user agent string', () => {
    expect(detectPlatform({ userAgent: UA.winEdge, userAgentData: { platform: 'macOS' } })).toBe('mac');
    expect(detectPlatform({ userAgent: UA.macChrome, userAgentData: { platform: 'Windows' } })).toBe('windows');
    expect(detectPlatform({ userAgent: UA.chromebook, userAgentData: { platform: 'Chrome OS' } })).toBe('chromeos');
    // An empty hint falls back to the string.
    expect(detectPlatform({ userAgent: UA.linuxFirefox, userAgentData: { platform: '' } })).toBe('linux');
  });

  it('knows the browser family', () => {
    expect(detectBrowser({ userAgent: UA.macSafari })).toBe('safari');
    expect(detectBrowser({ userAgent: UA.macChrome })).toBe('chromium');
    expect(detectBrowser({ userAgent: UA.winEdge })).toBe('chromium');
    expect(detectBrowser({ userAgent: UA.iphoneChrome })).toBe('chromium');
    expect(detectBrowser({ userAgent: UA.linuxFirefox })).toBe('firefox');
  });

  it('phones and tablets are mobile, computers are not', () => {
    expect(['iphone', 'ipad', 'android'].every((p) => isMobile(p as never))).toBe(true);
    expect(['mac', 'windows', 'linux', 'chromeos'].some((p) => isMobile(p as never))).toBe(false);
  });
});

describe('how Edgeline is open', () => {
  const fakeWindow = (opts: { desktop?: boolean; standalone?: boolean }) =>
    ({
      __BETAI_DESKTOP__: opts.desktop ? { version: '0.1.0', appUrl: 'https://app.example.test' } : undefined,
      matchMedia: () => ({ matches: !!opts.standalone }),
      navigator: {},
    }) as unknown as Window;

  it('in the desktop app, as an installed web app, or in a tab', () => {
    expect(runningAs(fakeWindow({ desktop: true }))).toBe('desktop-app');
    expect(runningAs(fakeWindow({ standalone: true }))).toBe('installed');
    expect(runningAs(fakeWindow({}))).toBe('browser');
  });
});
