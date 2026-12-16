import { expect, test, type Route } from '@playwright/test';

/**
 * AWS dev pauses its database when nobody uses it. The first calls after a pause answer
 * 503 DATABASE_WAKING (with Retry-After). The app then shows a calm message, waits and tries the
 * GET again by itself; after about 45 s it shows the normal error with Try again.
 * page.route plays the waking server; everything else is the real local API.
 */

const WAKING = {
  status: 503,
  contentType: 'application/json',
  headers: { 'Retry-After': '1' },
  body: JSON.stringify({
    error: {
      code: 'DATABASE_WAKING',
      message: 'The server is waking up after a quiet spell. This takes about 15 seconds. Please try again in a moment.',
    },
  }),
};

const isBets = (url: URL) => url.pathname === '/v1/bets';
const errorState = 'main .state:has(.state__icon--error)';

test('a waking server: a calm message, automatic retries, then the page loads', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  let calls = 0;
  let wake = false;
  await page.route(isBets, async (route: Route) => {
    if (route.request().method() !== 'GET' || wake) return route.fallback();
    calls += 1;
    return route.fulfill(WAKING);
  });
  await page.goto('/bets');
  await expect(page.getByText('Waking up the server.')).toBeVisible();
  await expect(page.getByText(/This takes about 15 seconds\./)).toBeVisible();
  // At least two waking answers (Retry-After is 1 s here), then the server is awake.
  await expect.poll(() => calls, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  const loaded = page.waitForResponse((res) => isBets(new URL(res.url())) && res.status() === 200);
  wake = true;
  await loaded;
  await expect(page.getByText('Waking up the server.')).toHaveCount(0);
  await expect(page.locator(errorState)).toHaveCount(0);
});

test('a server that does not wake: after about 45 s the normal error with Try again', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
  let calls = 0;
  let wake = false;
  await page.route(isBets, async (route: Route) => {
    if (route.request().method() !== 'GET' || wake) return route.fallback();
    calls += 1;
    return route.fulfill(WAKING);
  });
  const started = Date.now();
  await page.goto('/bets');
  await expect(page.getByText('Waking up the server.')).toBeVisible();
  const retry = page.locator(errorState).getByRole('button', { name: 'Try again' });
  await expect(retry).toBeVisible({ timeout: 70_000 });
  const waited = Date.now() - started;
  expect(waited, 'gave up too early').toBeGreaterThan(40_000);
  await expect(page.locator(errorState)).toContainText('taking longer than usual to wake up');
  await expect(page.getByText('Waking up the server.')).toHaveCount(0);
  // One page load waited the whole window: TanStack Query added no extra rounds of its own.
  const before = calls;
  await page.waitForTimeout(3_000);
  expect(calls).toBe(before);

  // The server is awake now: Try again loads the page.
  wake = true;
  await retry.click();
  await expect(page.locator(errorState)).toHaveCount(0, { timeout: 20_000 });
});
