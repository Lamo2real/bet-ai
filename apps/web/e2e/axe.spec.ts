import { expect, test, type Page, type Route } from '@playwright/test';
import { PAGES, awaitingCards, awaitingRecs, openPage, reseedDemo, setStopBetting } from './helpers';
import { scan } from './support/axe';

/**
 * WCAG 2.2 AA rules engine (axe-core, roadmap decision 7). Every page and the open states that matter
 * are scanned at a phone (390x844) and a desktop (1440x900). Every rule in the tags below runs,
 * colour contrast included, and any violation of any impact fails the test. Nothing is excluded:
 * the decorative backdrop is aria-hidden and holds no text, so axe has nothing to check there.
 */
const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 900 },
] as const;

const ROUTES = [
  ...PAGES.map((p) => ({ key: p.key, path: p.path, h1: p.h1 as string })),
  { key: 'live', path: '/live', h1: 'Matches' },
  { key: 'settings leaf', path: '/settings/money/limits', h1: 'Settings' },
  { key: 'not found', path: '/no-such-page', h1: 'Page not found' },
];

test.describe('axe WCAG 2.2 AA', () => {
  test.beforeAll(() => reseedDemo());

  for (const vp of VIEWPORTS) {
    test.describe(`@ ${vp.name} ${vp.width}x${vp.height}`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width: vp.width, height: vp.height });
      });

      for (const r of ROUTES) {
        test(`page: ${r.key}`, async ({ page }) => {
          await openPage(page, r.path, r.h1);
          expect(await scan(page)).toEqual([]);
        });
      }

      test('page: pick details', async ({ page }) => {
        const rec = (await awaitingRecs())[0]!;
        await openPage(page, `/picks/${rec.id}`, 'Pick details');
        expect(await scan(page)).toEqual([]);
      });

      test('page: sign-in screen', async ({ page }) => {
        // Sign-in on with a fake config; nothing is sent anywhere, the screen only renders.
        await page.route('**/config.json', (route) =>
          route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({
              stage: 'test',
              auth: {
                mode: 'cognito',
                region: 'eu-north-1',
                userPoolId: 'eu-north-1_fake',
                clientId: 'fake-client-id',
                hostedDomain: 'https://fake-cognito.test',
                redirectPath: '/auth/callback',
              },
            }),
          }),
        );
        await page.goto('/');
        await expect(page.locator('h1')).toHaveText('The AI does the reading. You decide.');
        expect(await scan(page)).toEqual([]);
      });

      test('open: ACCEPT BET sheet', async ({ page }) => {
        await openPage(page, '/picks', 'Picks');
        await awaitingCards(page).first().getByRole('button', { name: /accept bet/i }).click();
        const sheet = page.getByRole('dialog');
        await expect(sheet).toBeVisible();
        await expect(sheet).toContainText('No real money is used.');
        expect(await scan(page)).toEqual([]);
        // Close without placing anything.
        await page.keyboard.press('Escape');
        await expect(sheet).toBeHidden();
      });

      test("open: DON'T BET undo row", async ({ page }) => {
        await openPage(page, '/picks', 'Picks');
        await awaitingCards(page).first().getByRole('button', { name: /don.?t bet/i }).click();
        const row = page.locator('.rec-skipped').first();
        await expect(row.getByRole('button', { name: 'Undo' })).toBeVisible();
        // Only what this state adds (the row and, on wider screens, the skip toast): the Picks page
        // itself is scanned above, and a full scan of every card can outlast the 10 s undo window.
        const toast = page.locator('.toast').filter({ hasText: 'Skipped. No bet placed.' });
        const only = ['.rec-skipped', ...((await toast.count()) > 0 ? ['.toast'] : [])];
        expect(await scan(page, only)).toEqual([]);
        // Still in its window: the scan saw the open state, and Undo puts the pick back.
        await row.getByRole('button', { name: 'Undo' }).click();
        await expect(row).toBeHidden();
      });

      test('open: new version pop-up', async ({ page }) => {
        await openPage(page, '/');
        await page.route('**/version.json*', (route: Route) =>
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ buildId: 'e2e-axe-build' }) }),
        );
        const answered = page.waitForResponse((res) => res.url().includes('/version.json'));
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await answered;
        await expect(page.getByRole('dialog', { name: 'A new version is ready' })).toBeVisible();
        expect(await scan(page)).toEqual([]);
      });

      test('open: notifications panel', async ({ page }) => {
        await openPage(page, '/');
        await page.getByRole('banner').getByRole('button', { name: /^Notifications/ }).click();
        const panel = page.getByRole('region', { name: 'Notifications' });
        await expect(panel).toBeVisible();
        await expect(panel.locator('[aria-busy="true"], .skeleton')).toHaveCount(0);
        expect(await scan(page)).toEqual([]);
      });

      test('open: "What does this mean?" tip', async ({ page }) => {
        await openPage(page, '/accounts', 'Accounts');
        const tip = page.getByRole('button', { name: /What does ".*" mean\?/ }).first();
        await tip.click();
        await expect(tip).toHaveAttribute('aria-expanded', 'true');
        expect(await scan(page)).toEqual([]);
      });

      test('open: confirmation before allowing betting again', async ({ page }) => {
        await setStopBetting(true);
        try {
          await openPage(page, '/settings/money/stop', 'Settings');
          await page.getByRole('switch', { name: 'Stop betting' }).click();
          const dialog = page.getByRole('alertdialog');
          await expect(dialog.getByRole('heading')).toHaveText('Allow betting again?');
          expect(await scan(page)).toEqual([]);
          await page.keyboard.press('Escape');
          await expect(dialog).toBeHidden();
        } finally {
          await setStopBetting(false);
        }
      });

      test('open: command palette with results', async ({ page }) => {
        await openPage(page, '/', 'Home');
        await page.keyboard.press('/');
        const dialog = page.getByRole('dialog', { name: 'Search and go to' });
        const box = dialog.getByRole('combobox', { name: 'Search pages and settings' });
        await expect(box).toBeFocused();
        await box.fill('bet');
        await expect(dialog.getByRole('option').first()).toBeVisible();
        expect(await scan(page)).toEqual([]);
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
      });

      if (vp.name === 'phone') {
        test('open: More menu', async ({ page }) => {
          await openPage(page, '/');
          await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'More' }).click();
          await expect(page.getByRole('dialog')).toBeVisible();
          expect(await scan(page)).toEqual([]);
        });
      }
    });
  }
});
