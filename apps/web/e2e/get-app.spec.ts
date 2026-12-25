import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { openPage } from './helpers';

/**
 * Get the app: the right first download for each system, "Coming soon" for files that are not
 * published, no sideways scrolling, and no axe violations. GitHub is never called: the release answer
 * (the file list that stands in for desktop-latest/latest.json) is mocked.
 */

const RELEASE_API = 'https://api.github.com/repos/Lamo2real/bet-ai/releases/tags/desktop-latest';
const DOWNLOAD = 'https://github.com/Lamo2real/bet-ai/releases/download/desktop-latest/';
const SHOTS = process.env.GETAPP_SHOTS_DIR;

const UA = {
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
};

/** Published: the Mac DMG, the Windows installer, the AppImage, SHA256SUMS and latest.json. Not yet: the MSI and the .deb. */
const RELEASE = {
  tag_name: 'desktop-latest',
  published_at: '2026-12-16T21:00:00Z',
  assets: [
    { name: 'bet-ai-mac-universal.dmg', size: 9_437_184, state: 'uploaded' },
    { name: 'bet-ai-windows-x64-setup.exe', size: 4_718_592, state: 'uploaded' },
    { name: 'bet-ai-linux-x86_64.AppImage', size: 83_886_080, state: 'uploaded' },
    { name: 'SHA256SUMS', size: 400, state: 'uploaded' },
    { name: 'latest.json', size: 1200, state: 'uploaded' },
  ],
};

async function mockRelease(page: Page, answer: 'release' | 'none' | 'down' = 'release') {
  await page.route(RELEASE_API, (route) => {
    if (answer === 'down') return route.abort('internetdisconnected');
    if (answer === 'none') return route.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}', headers: { 'access-control-allow-origin': '*' } });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(RELEASE), headers: { 'access-control-allow-origin': '*' } });
  });
}

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, 'no horizontal scrolling').toBeLessThanOrEqual(0);
}

async function axe(page: Page) {
  await page.waitForTimeout(600);
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

const CASES = [
  { name: 'desktop-1440x900-mac', width: 1440, height: 900, ua: UA.mac, heading: 'Edgeline for Mac', button: 'Download for Mac', file: 'bet-ai-mac-universal.dmg' },
  { name: 'tablet-768x1024-windows', width: 768, height: 1024, ua: UA.windows, heading: 'Edgeline for Windows', button: 'Download for Windows', file: 'bet-ai-windows-x64-setup.exe' },
  { name: 'iphone17-402x874', width: 402, height: 874, ua: UA.iphone, heading: 'Put Edgeline on your iPhone', button: null, file: null },
  { name: 'phone-375x812-android', width: 375, height: 812, ua: UA.android, heading: 'Put Edgeline on your phone', button: null, file: null },
] as const;

for (const c of CASES) {
  test.describe(`Get the app at ${c.width}x${c.height}`, () => {
    test.use({ userAgent: c.ua, viewport: { width: c.width, height: c.height } });

    test(`shows the right first choice (${c.name})`, async ({ page }) => {
      await mockRelease(page);
      await openPage(page, '/get-app', 'Get the app');
      const primary = page.locator('section#this-device');
      await expect(primary.getByRole('heading', { name: c.heading })).toBeVisible();
      if (c.button && c.file) {
        const link = primary.getByRole('link', { name: c.button });
        await expect(link).toBeVisible();
        await expect(link).toHaveAttribute('href', DOWNLOAD + c.file);
      } else {
        await expect(primary.getByText(/Add to Home Screen|Add to Home screen/).first()).toBeVisible();
        await expect(primary.getByRole('link')).toHaveCount(0);
      }
      if (c.name.includes('windows')) {
        // The MSI is not published in this answer: Coming soon, no link.
        await expect(primary.getByText('Coming soon')).toBeVisible();
        await expect(primary.locator('a[href$=".msi"]')).toHaveCount(0);
        await expect(primary.getByText(/More info/)).toBeVisible();
      }
      await expect(page.getByRole('heading', { name: 'Other systems' })).toBeVisible();
      await noSidewaysScroll(page);
      await shot(page, c.name);
      await axe(page);
    });
  });
}

test.describe('Get the app when nothing is published', () => {
  test.use({ userAgent: UA.mac, viewport: { width: 1440, height: 900 } });

  test('nothing published yet: Coming soon and no download links', async ({ page }) => {
    await mockRelease(page, 'none');
    await openPage(page, '/get-app', 'Get the app');
    const primary = page.locator('section#this-device');
    await expect(primary.getByText('Coming soon')).toBeVisible();
    // Nothing anywhere links to a file that is not there, the top bar included.
    await expect(page.locator('a[href*="/releases/download/"]')).toHaveCount(0);
    await expect(page.locator('header.topbar .dl-app')).toHaveCount(0);
    await shot(page, 'desktop-1440x900-mac-nothing-published');
  });

  test('GitHub unreachable: the button still links straight to the fixed file', async ({ page }) => {
    await mockRelease(page, 'down');
    await openPage(page, '/get-app', 'Get the app');
    const link = page.locator('section#this-device').getByRole('link', { name: 'Download for Mac' });
    await expect(link).toHaveAttribute('href', `${DOWNLOAD}bet-ai-mac-universal.dmg`);
    await shot(page, 'desktop-1440x900-mac-github-unreachable');
  });
});

test.describe('On a phone: from Home to the steps, and gone once it is there', () => {
  test.use({ userAgent: UA.iphone, viewport: { width: 402, height: 874 }, hasTouch: true });

  test('the card leads to the steps, and saying it is on the phone removes every offer', async ({ page }) => {
    await mockRelease(page);
    await openPage(page, '/', 'Home');
    await shot(page, 'iphone17-402x874-home-card');
    await page.getByRole('link', { name: 'Show me how' }).click();
    await expect(page.locator('h1')).toHaveText('Get the app');
    await expect(page.locator('#this-device .phone-step')).toHaveCount(5);
    await page.getByRole('button', { name: "It's on my phone" }).click();
    await expect(page.locator('#this-device .phone-step')).toHaveCount(0);
    await shot(page, 'iphone17-402x874-done');
    await openPage(page, '/', 'Home');
    await expect(page.getByRole('link', { name: 'Show me how' })).toHaveCount(0);
    await page.getByRole('button', { name: 'More' }).click();
    const more = page.getByRole('dialog', { name: 'More' });
    await expect(more.getByRole('link', { name: /Stop betting/ })).toBeVisible();
    await expect(more.getByRole('link', { name: /Get the app/ })).toHaveCount(0);
  });
});

test.describe('The Home tip on a computer without a top bar download', () => {
  // While the top bar offers the download the tip stays away (download-button.spec.ts). With nothing
  // published there is no top bar button, so the tip is the one prompt.
  test.use({ userAgent: UA.mac, viewport: { width: 1440, height: 900 } });

  test('the navigation and the Home tip lead to the page', async ({ page }) => {
    await mockRelease(page, 'none');
    await openPage(page, '/', 'Home');
    const tip = page.getByRole('complementary', { name: 'Get the app' });
    await expect(tip).toBeVisible();
    await shot(page, 'desktop-1440x900-home-tip');
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Get the app' }).click();
    await expect(page.locator('h1')).toHaveText('Get the app');
  });
});
