import { expect, test } from '@playwright/test';

/**
 * FR-2 and FR-3: the mode chips are always visible. When the API is down we cannot know the mode,
 * so the top bar says so, and error screens never show counts of zero.
 */
test.describe('API unreachable', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/v1/**', (route) => route.abort('connectionrefused'));
  });

  for (const path of ['/', '/picks', '/bets', '/performance', '/health']) {
    test(`${path} says the mode is unknown`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(path);
      await expect(page.locator('h1')).toBeVisible();
      await expect(page.getByRole('banner').getByText('Mode unknown (offline)')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole('banner').getByText('Paper mode')).toHaveCount(0);
      if (path === '/bets') await page.screenshot({ path: 'e2e/.artifacts/offline-bets.png' });
    });
  }

  test('the Bets page shows no zero counts while it cannot load', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/bets');
    await expect(page.getByRole('radio', { name: /Paper bets/ })).toBeVisible();
    await expect(page.getByText('Paper bets (0)')).toHaveCount(0);
    await expect(page.getByText('Real money (0)')).toHaveCount(0);
    await expect(page.getByText('Mode unknown (offline)')).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: 'e2e/.artifacts/offline-bets-phone.png' });
  });
});
