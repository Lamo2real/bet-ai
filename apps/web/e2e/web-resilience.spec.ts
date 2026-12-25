import { expect, test, type Page } from '@playwright/test';
import { stopRewrites } from './intercept';
import { awaitingCards, getSettings, listBets, openPage, reseedDemo, setStopBetting } from './helpers';

/**
 * The app keeps what it shows when the server has a bad moment (a paused dev database wakes up in 13
 * to 15 s, and API Gateway can answer 500 or 503 meanwhile):
 * - a failed background refresh never takes away an open ACCEPT BET sheet, and the bet's answer shows;
 * - a 500 says "Mode unknown", never "(offline)";
 * - a slow first answer says the server may be waking up;
 * - the first paint is never empty (React Router hydrate fallback, no warning).
 * And two fixes around DON'T BET and STOP BETTING: the row's Undo closes the skip toast, and Stop
 * betting is in the phone More sheet and lands on the switch without changing it.
 *
 * Only GET answers are changed on the way to the page. ACCEPT BET and DON'T BET go to the real API.
 */

// Our own error body: a bare `{"message": ...}` 500 is API Gateway's answer while the app wakes up,
// which `api/waking.ts` waits out instead of failing.
const serverError = {
  status: 500,
  contentType: 'application/json',
  body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.' } }),
};

/** GET /v1/recommendations (with any filter) answers 500 until the route is removed. */
async function failRecommendationPolls(page: Page): Promise<() => Promise<void>> {
  const match = (url: URL) => url.pathname === '/v1/recommendations';
  const handler = (route: Parameters<Parameters<Page['route']>[1]>[0]) =>
    route.request().method() === 'GET' ? route.fulfill(serverError) : route.fallback();
  await page.route(match, handler);
  return () => page.unroute(match, handler);
}

test.describe('When the server has a bad moment', () => {
  test.beforeAll(() => reseedDemo());
  test.afterEach(({ page }) => stopRewrites(page));

  for (const size of [
    { name: 'phone', width: 390, height: 844 },
    { name: 'desktop', width: 1280, height: 900 },
  ]) {
    test(`the ACCEPT BET sheet stays open when the picks refresh fails, and shows the answer @ ${size.name}`, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.clock.install();
      await openPage(page, '/picks', 'Picks');
      const card = awaitingCards(page).first();
      const recId = await card.locator('xpath=ancestor::*[@data-rec-id][1]').getAttribute('data-rec-id');
      expect(recId).toBeTruthy();
      await card.getByRole('button', { name: /accept bet/i }).click();
      const sheet = page.getByRole('dialog', { name: 'Place this paper bet?' });
      await expect(sheet).toBeVisible();

      // The 30 s poll fails, and so do its two retries.
      const restore = await failRecommendationPolls(page);
      await page.clock.fastForward('00:31');
      await page.clock.fastForward('00:05');
      await page.clock.fastForward('00:05');
      await expect(page.getByText(/Couldn't refresh\. Showing what we had at \d\d:\d\d\./)).toBeAttached();
      await expect(page.getByText("Your picks didn't load")).toHaveCount(0);
      await expect(sheet).toBeVisible();

      // Place it while the refreshes keep failing: the answer must still show in the sheet.
      await sheet.getByRole('button', { name: 'Yes, place paper bet' }).click();
      const placed = page.getByRole('dialog', { name: 'Paper bet placed' });
      await expect(placed).toBeVisible({ timeout: 20_000 });

      // The real list no longer has the pick (it is not waiting any more): the open sheet stays anyway.
      await restore();
      await page.clock.fastForward('00:31');
      await expect(placed).toBeVisible();
      await page.screenshot({ path: `e2e/.artifacts/resilience-accept-${size.name}.png` });
      await placed.getByRole('button', { name: 'Done' }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect((await listBets()).some((b) => b.recommendationId === recId)).toBe(true);
    });
  }

  test('a server error says "Mode unknown", not offline', async ({ page }) => {
    await page.route('**/v1/**', (route) => route.fulfill(serverError));
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/');
    await expect(page.locator('h1')).toBeVisible();
    const banner = page.getByRole('banner');
    await expect(banner.getByText('Mode unknown', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(banner.getByText(/offline/)).toHaveCount(0);
  });

  test('a slow first answer says the server may be waking up', async ({ page }) => {
    await page.route('**/v1/**', async (route) => {
      await new Promise((r) => setTimeout(r, 12_000));
      await route.fallback();
    });
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of ['/health', '/settings']) {
      await page.goto(path);
      await expect(page.getByRole('status').filter({ hasText: 'Still loading. The server can take up to 20 seconds to wake up.' })).toBeVisible({
        timeout: 11_000,
      });
    }
  });

  test('the first paint is never empty and React Router has its hydrate fallback', async ({ page }) => {
    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (/HydrateFallback/.test(msg.text())) warnings.push(msg.text());
    });
    // Hold the page chunk back for a moment, so the first paint is the fallback.
    await page.route(/\/src\/pages\/bets\/BetsPage\.tsx/, async (route) => {
      await new Promise((r) => setTimeout(r, 1_500));
      await route.fallback();
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/bets');
    await expect(page.getByRole('status').filter({ hasText: 'Loading Edgeline' })).toBeVisible();
    await expect(page.locator('h1')).toHaveText('My bets', { timeout: 20_000 });
    expect(warnings).toEqual([]);
  });
});

test.describe("DON'T BET and STOP BETTING", () => {
  test.beforeAll(() => reseedDemo());

  test("the row's Undo after Don't bet also closes the skip toast", async ({ page }) => {
    const rejects: string[] = [];
    page.on('request', (req) => {
      if (req.method() === 'POST' && /\/reject$/.test(new URL(req.url()).pathname)) rejects.push(req.url());
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPage(page, '/picks', 'Picks');
    await awaitingCards(page).first().getByRole('button', { name: /don.?t bet/i }).click();
    const toast = page.locator('.toast').filter({ hasText: 'Skipped. No bet placed.' });
    await expect(toast).toBeVisible();

    await page.locator('.rec-skipped').first().getByRole('button', { name: 'Undo' }).click();
    await expect(toast).toHaveCount(0, { timeout: 3_000 });
    await expect(page.getByText('Too late to undo')).toHaveCount(0);
    await page.waitForTimeout(10_500);
    expect(rejects).toEqual([]);
  });

  test('the phone More sheet has Stop betting, and it lands on the switch without changing it', async ({ page }) => {
    await setStopBetting(false);
    await page.setViewportSize({ width: 390, height: 844 });
    await openPage(page, '/picks', 'Picks');
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'More' }).click();
    const sheet = page.getByRole('dialog', { name: 'More' });
    const entry = sheet.getByRole('link', { name: /Stop betting/ });
    await expect(entry).toBeVisible();
    await entry.click();
    await expect(page).toHaveURL(/\/settings\/money\/stop#leaf-money-globalStop$/);
    const toggle = page.getByRole('switch', { name: 'Stop betting' });
    await expect(toggle).toBeFocused();
    // Only opened: still off, one deliberate tap away.
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect((await getSettings()).money.globalStop).toBe(false);
    await page.screenshot({ path: 'e2e/.artifacts/stop-from-more-390.png' });
  });

  test('the desktop sidebar shows Stop betting in the System group', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPage(page, '/', 'Home');
    const system = page.getByRole('navigation', { name: 'Main' }).getByRole('list', { name: 'System' });
    await system.getByRole('link', { name: 'Stop betting' }).click();
    await expect(page).toHaveURL(/\/settings\/money\/stop#leaf-money-globalStop$/);
    await expect(page.getByRole('switch', { name: 'Stop betting' })).toHaveAttribute('aria-checked', 'false');
  });
});
