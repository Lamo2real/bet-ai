import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { openPage } from './helpers';

/**
 * "What's new": after an update (a person whose last seen release is older than the newest one) a
 * box lists what changed, "Show me" opens the page and lights up the new thing, and the new thing
 * keeps a "New" mark until it is used.
 */
/**
 * The real release list with one older release added at the end, which the person "already saw", so
 * every real release counts as new (the walk-through needs the releases that point at things on screen).
 */
async function seenOnlyAnOlderRelease(page: Page): Promise<void> {
  const older = { id: 'e2e-older', date: '2025-01-01', title: 'Older', changes: [{ id: 'x', kind: 'new', title: 'Old', plain: 'Old.' }] };
  await page.route('**/src/whatsnew/releases.json*', async (route) => {
    // Read the list from disk: Vite serves a large JSON file as JSON.parse("..."), not as a literal.
    const real: unknown[] = JSON.parse(readFileSync(new URL('../src/whatsnew/releases.json', import.meta.url), 'utf8'));
    await route.fulfill({ contentType: 'text/javascript', body: `export default ${JSON.stringify([...real, older])};` });
  });
  await page.addInitScript(() => window.localStorage.setItem('bet-ai:whatsnew-seen', 'e2e-older'));
}

async function cameFromOlderVersion(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (!window.localStorage.getItem('bet-ai:whatsnew-seen')) window.localStorage.setItem('bet-ai:whatsnew-seen', 'an-older-release');
  });
}

test.describe("what's new", () => {
  test('desktop: opens after an update, Show me lights up the new thing, Done leaves a New mark', async ({ page }) => {
    await seenOnlyAnOlderRelease(page);
    await openPage(page, '/');
    const box = page.getByRole('dialog', { name: "What's new" });
    await expect(box).toBeVisible();
    await expect(box).toContainText('Every person has their own private account');

    const results = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
    expect(results.violations).toEqual([]);

    await box.getByRole('button', { name: 'Show me' }).click();
    await expect(box).toHaveCount(0);
    const bar = page.getByRole('region', { name: "What's new, walk through" });
    // The newest first: the AI model setting, then the AI keys page, then Get the app.
    await expect(bar).toContainText('1 of 7');
    await expect(page).toHaveURL(/\/settings\/picks\/ai$/);
    await expect(page.locator('[data-whatsnew="ai-model"]')).toHaveAttribute('data-whatsnew-focus', '');

    await bar.getByRole('button', { name: 'Next' }).click();
    await expect(bar).toContainText('2 of 7');
    await expect(page).toHaveURL(/\/admin\/ai$/);
    await expect(page.locator('[data-whatsnew="ai-keys"]')).toHaveAttribute('data-whatsnew-focus', '');

    await bar.getByRole('button', { name: 'Next' }).click();
    await expect(bar).toContainText('3 of 7');
    await expect(page).toHaveURL(/\/get-app$/);
    await expect(page.locator('[data-whatsnew="get-app"]')).toHaveAttribute('data-whatsnew-focus', '');

    await bar.getByRole('button', { name: 'Next' }).click();
    await expect(bar).toContainText('4 of 7');
    await expect(page).toHaveURL(/\/settings\/money\/stop$/);
    await expect(page.locator('[data-whatsnew="nav-stop"]')).toHaveAttribute('data-whatsnew-focus', '');

    await bar.getByRole('button', { name: 'Next' }).click();
    await expect(bar).toContainText('5 of 7');
    await expect(page).toHaveURL(/\/help$/);
    // The desktop app answer in the Help questions.
    await expect(page.locator('[data-whatsnew="desktop-app"]')).toHaveAttribute('data-whatsnew-focus', '');
    await expect(page.locator('[data-whatsnew="desktop-app"]')).toContainText('Can I use bet-ai as an app on my computer?');

    await bar.getByRole('button', { name: 'Next' }).click();
    await expect(bar).toContainText('6 of 7');
    await expect(page).toHaveURL(/\/help$/);
    await expect(page.locator('[data-whatsnew="whatsnew"]')).toHaveAttribute('data-whatsnew-focus', '');

    await bar.getByRole('button', { name: 'Next' }).click();
    await expect(page).toHaveURL(/\/settings\/appearance\/background$/);
    await expect(page.locator('[data-whatsnew="bg-colours"]')).toHaveAttribute('data-whatsnew-focus', '');
    await bar.getByRole('button', { name: 'Done' }).click();
    await expect(bar).toHaveCount(0);
    // Still marked New until it is used.
    await expect(page.locator('[data-whatsnew="bg-colours"]')).toHaveAttribute('data-whatsnew-new', '');
  });

  test('phone 390x844: fits the window and Got it closes it for good', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await cameFromOlderVersion(page);
    await openPage(page, '/');
    const box = page.getByRole('dialog', { name: "What's new" });
    await expect(box).toBeVisible();
    const rect = await box.boundingBox();
    expect(rect!.x).toBeGreaterThanOrEqual(0);
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(390);
    expect(rect!.y + rect!.height).toBeLessThanOrEqual(844);
    await box.getByRole('button', { name: 'Got it, thanks' }).click();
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
