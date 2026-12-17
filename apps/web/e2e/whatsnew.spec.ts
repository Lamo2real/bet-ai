import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { openPage } from './helpers';

/**
 * A fixed release list (one release the person "already saw" and one new release with a single thing
 * to show), so the walk-through does not change every time a release is added to releases.json.
 */
async function seenOnlyAnOlderRelease(page: Page): Promise<void> {
  const releases = [
    {
      id: 'e2e-new',
      date: '2026-01-02',
      title: 'Your own colours behind the glass',
      changes: [
        {
          id: 'own-colours',
          kind: 'new',
          title: 'Your own colours behind the glass',
          plain: 'Pick your own colours.',
          path: '/settings/appearance/background',
          anchor: 'bg-colours',
        },
      ],
    },
    { id: 'e2e-older', date: '2025-01-01', title: 'Older', changes: [{ id: 'x', kind: 'new', title: 'Old', plain: 'Old.' }] },
  ];
  await page.route('**/src/whatsnew/releases.json*', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: `export default ${JSON.stringify(releases)};` }),
  );
  await page.addInitScript(() => window.localStorage.setItem('bet-ai:whatsnew-seen', 'e2e-older'));
}

async function cameFromOlderVersion(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (!window.localStorage.getItem('bet-ai:whatsnew-seen')) window.localStorage.setItem('bet-ai:whatsnew-seen', 'an-older-release');
  });
}

/**
 * "What's new": after an update (a person whose last seen release is older than the newest one) a
 * box lists what changed, the "Go to ..." button opens the page and lights up the new thing, and the new thing
 * keeps a "New" mark until it is used.
 */
test.describe("what's new", () => {
  test('desktop: opens after an update, the named button lights up the new thing, which keeps a New mark', async ({ page }) => {
    await seenOnlyAnOlderRelease(page);
    await openPage(page, '/');
    const box = page.getByRole('dialog', { name: "What's new" });
    await expect(box).toBeVisible();
    await expect(box).toContainText('Your own colours behind the glass');

    const results = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
    expect(results.violations).toEqual([]);

    await box.getByRole('button', { name: 'Go to Settings' }).click();
    await expect(box).toHaveCount(0);
    const bar = page.getByRole('region', { name: "What's new, walk through" });
    await expect(bar).toContainText('1 of 1');
    await expect(page).toHaveURL(/\/settings\/appearance\/background$/);
    await expect(page.locator('[data-whatsnew="bg-colours"]')).toHaveAttribute('data-whatsnew-focus', '');
    await bar.getByRole('button', { name: 'Done' }).click();
    await expect(bar).toHaveCount(0);
    // Still marked New until it is used.
    await expect(page.locator('[data-whatsnew="bg-colours"]')).toHaveAttribute('data-whatsnew-new', '');
  });

  test('phone 390x844: fits the window and Close closes it for good', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await cameFromOlderVersion(page);
    await openPage(page, '/');
    const box = page.getByRole('dialog', { name: "What's new" });
    await expect(box).toBeVisible();
    const rect = await box.boundingBox();
    expect(rect!.x).toBeGreaterThanOrEqual(0);
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(390);
    expect(rect!.y + rect!.height).toBeLessThanOrEqual(844);
    await box.getByRole('button', { name: 'Close' }).click();
    await expect(box).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('dialog', { name: "What's new" })).toHaveCount(0);
  });

  test('a first visit shows nothing, and Help can show the history again', async ({ page }) => {
    await openPage(page, '/help', 'Help');
    await expect(page.getByRole('dialog', { name: "What's new" })).toHaveCount(0);
    await page.getByRole('button', { name: 'See everything that changed' }).click();
    await expect(page.getByRole('dialog', { name: "What's new" })).toContainText('Everything that changed');
  });

  test('the new-version card says what is new', async ({ page }) => {
    await openPage(page, '/');
    await page.unroute('**/version.json*');
    await page.route('**/version.json*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ buildId: 'e2e-new-build-wn', release: { id: 'r', title: 'Your own colours', count: 3 } }),
      }),
    );
    const answered = page.waitForResponse((res) => res.url().includes('/version.json'));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await answered;
    const card = page.getByRole('dialog', { name: 'A new version is ready' });
    await expect(card).toContainText('New: Your own colours. After you update, we show you what changed.');
  });
});
