import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { openPage } from './helpers';

/**
 * The top bar Download button: the right installer per system, gone after one click (and after a
 * reload), never on a phone and never inside the desktop app. GitHub is never called: the download is
 * answered here with a tiny stand-in file.
 */

const DOWNLOAD = 'https://github.com/Lamo2real/bet-ai/releases/download/desktop-latest/';
const SHOTS = process.env.DOWNLOAD_SHOTS_DIR;

const UA = {
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
};

async function fakeGitHub(page: Page) {
  // No real request leaves the machine: the release API is down and the file is a stand-in.
  await page.route('https://api.github.com/**', (route) => route.abort('internetdisconnected'));
  await page.route(`${DOWNLOAD}**`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/octet-stream',
      headers: { 'content-disposition': `attachment; filename="${route.request().url().split('/').pop()}"` },
      body: 'stand-in installer',
    }),
  );
}

const topBar = (page: Page) => page.locator('header.topbar');

const SYSTEMS = [
  { name: 'mac', ua: UA.mac, label: 'Download for Mac', file: 'bet-ai-mac-universal.dmg', system: 'Mac', pageLabel: 'Download for Mac' },
  { name: 'windows', ua: UA.windows, label: 'Download for Windows', file: 'bet-ai-windows-x64-setup.exe', system: 'Windows', pageLabel: 'Download for Windows' },
  { name: 'linux', ua: UA.linux, label: 'Download for Linux', file: 'bet-ai-linux-x86_64.AppImage', system: 'Linux', pageLabel: 'Download AppImage' },
] as const;

for (const s of SYSTEMS) {
  test.describe(`Top bar download on ${s.system}`, () => {
    test.use({ userAgent: s.ua, viewport: { width: 1440, height: 900 } });

    test(`one click downloads ${s.file}, then the button is gone for good`, async ({ page }) => {
      await fakeGitHub(page);
      await openPage(page, '/', 'Home');
      const button = topBar(page).getByRole('link', { name: s.label });
      await expect(button).toBeVisible();
      await expect(button).toHaveAttribute('href', DOWNLOAD + s.file);
      if (s.name === 'mac' && SHOTS) await page.screenshot({ path: `${SHOTS}/desktop-1440x900-mac-topbar.png` });

      const download = page.waitForEvent('download');
      await button.click();
      expect((await download).suggestedFilename()).toBe(s.file);

      await expect(topBar(page).getByRole('link', { name: /^Download/ })).toHaveCount(0);
      await expect(page.getByText('Open the file to install Edgeline.')).toBeVisible();
      // The chips do not slide under the pointer, so no tooltip opens by itself.
      await page.waitForTimeout(500);
      await expect(topBar(page).getByRole('tooltip')).toHaveCount(0);
      if (s.name === 'mac' && SHOTS) await page.screenshot({ path: `${SHOTS}/desktop-1440x900-mac-after-click.png` });

      await page.reload();
      await expect(page.locator('h1')).toHaveText('Home');
      await expect(topBar(page).getByRole('link', { name: /^Download/ })).toHaveCount(0);

      // Get the app still offers it.
      await openPage(page, '/get-app', 'Get the app');
      await expect(page.locator('section#this-device').getByRole('link', { name: s.pageLabel })).toHaveAttribute('href', DOWNLOAD + s.file);
    });
  });
}

for (const v of [
  { width: 768, height: 1024, name: 'tablet-768x1024', size: 'compact' },
  { width: 1024, height: 768, name: 'tablet-1024x768', size: 'medium' },
  { width: 1180, height: 820, name: 'desktop-1180x820', size: 'medium' },
  { width: 1280, height: 800, name: 'desktop-1280x800', size: 'medium' },
] as const) {
  test.describe(`Top bar download at ${v.width} px`, () => {
    test.use({ userAgent: UA.windows, viewport: { width: v.width, height: v.height } });
    test(v.size === 'compact' ? 'a round icon with the full name, and the page title keeps its room' : '"Download" on the button, and the page title keeps its room', async ({ page }) => {
      await fakeGitHub(page);
      for (const [path, h1] of [['/', 'Home'], ['/health', 'System health'], ['/performance', 'Results'], ['/settings', 'Settings']] as const) {
        await openPage(page, path, h1);
        const button = topBar(page).getByRole('link', { name: 'Download for Windows' });
        await expect(button).toBeVisible();
        const box = await button.boundingBox();
        if (v.size === 'compact') {
          expect(box?.width).toBe(44);
        } else {
          await expect(button.locator('.dl-app__label')).toHaveText('Download for Windows');
          // "Download" is shown; "for Windows" is read out only.
          await expect(button.locator('.dl-app__label > .visually-hidden')).toHaveText('for Windows');
          expect(box?.height).toBe(44);
          expect(box?.width).toBeGreaterThan(44);
          expect(box?.width).toBeLessThan(140);
        }
        // No title is broken inside a word: every word fits on its line.
        const brokenWord = await page.locator('h1.topbar__title').evaluate((el) => {
          const words = (el.textContent ?? '').split(' ');
          return words.some((w) => {
            const probe = document.createElement('span');
            probe.textContent = w;
            probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:inherit;letter-spacing:inherit';
            el.appendChild(probe);
            const tooWide = probe.getBoundingClientRect().width > el.getBoundingClientRect().width + 0.5;
            probe.remove();
            return tooWide;
          });
        });
        expect(brokenWord, `${h1} fits without breaking a word`).toBe(false);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow).toBeLessThanOrEqual(0);
        if (SHOTS && path === '/') await page.screenshot({ path: `${SHOTS}/${v.name}-windows-topbar.png` });
      }
    });
  });
}

test.describe('No top bar download when the file is not published', () => {
  test.use({ userAgent: UA.mac, viewport: { width: 1440, height: 900 } });
  test('GitHub lists the release without the Mac file: no button, the Home tip instead', async ({ page }) => {
    await page.route('https://api.github.com/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ name: 'bet-ai desktop apps 0.2.0', assets: [{ name: 'bet-ai-windows-x64-setup.exe', size: 1, state: 'uploaded' }] }),
      }),
    );
    await openPage(page, '/', 'Home');
    await expect(page.getByRole('complementary', { name: 'Get the app' })).toBeVisible();
    await expect(page.locator('.dl-app')).toHaveCount(0);
    await expect(page.locator(`a[href^="${DOWNLOAD}"]`)).toHaveCount(0);
  });
  test('while the button shows, Home has no second prompt', async ({ page }) => {
    await fakeGitHub(page);
    await openPage(page, '/', 'Home');
    await expect(topBar(page).getByRole('link', { name: 'Download for Mac' })).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Get the app' })).toHaveCount(0);
  });
});

test.describe('No top bar download on an iPhone', () => {
  test.use({ userAgent: UA.iphone, viewport: { width: 402, height: 874 }, hasTouch: true, isMobile: true });
  test('no Download button; Get the app stays in More', async ({ page }) => {
    await fakeGitHub(page);
    await openPage(page, '/', 'Home');
    await expect(page.locator('.dl-app')).toHaveCount(0);
    await expect(page.locator(`a[href^="${DOWNLOAD}"]`)).toHaveCount(0);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/iphone17-402x874-home.png` });
  });
});

test.describe('No top bar download inside the desktop app', () => {
  test.use({ userAgent: UA.mac, viewport: { width: 1440, height: 900 } });
  test('the shell flag hides it', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, '__BETAI_DESKTOP__', { value: Object.freeze({ version: '0.2.0', appUrl: location.origin }) });
    });
    await fakeGitHub(page);
    await openPage(page, '/', 'Home');
    await expect(page.locator('.dl-app')).toHaveCount(0);
  });
  test('the Tauri globals hide it too', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {} });
    });
    await fakeGitHub(page);
    await openPage(page, '/', 'Home');
    await expect(page.locator('.dl-app')).toHaveCount(0);
  });
});

test.describe('Top bar download accessibility', () => {
  test.use({ userAgent: UA.mac, viewport: { width: 1440, height: 900 } });
  test('with the keyboard: Enter downloads and focus moves on to Search', async ({ page }) => {
    await fakeGitHub(page);
    await openPage(page, '/', 'Home');
    const button = topBar(page).getByRole('link', { name: 'Download for Mac' });
    await button.focus();
    const download = page.waitForEvent('download');
    await page.keyboard.press('Enter');
    await download;
    await expect(button).toHaveCount(0);
    await expect(topBar(page).locator('.palette-trigger')).toBeFocused();
  });
  test('no axe violations in the top bar with the button', async ({ page }) => {
    await fakeGitHub(page);
    await openPage(page, '/', 'Home');
    await expect(topBar(page).getByRole('link', { name: 'Download for Mac' })).toBeVisible();
    await page.waitForTimeout(600);
    const result = await new AxeBuilder({ page }).include('header.topbar').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });
});
