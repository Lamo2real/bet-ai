import { expect, test } from '@playwright/test';
import { awaitingCards, awaitingRecs, openPage, reseedDemo } from './helpers';

/**
 * DON'T BET gives a 10 second undo window. Leaving the page inside that window must not lose the skip
 * (finding 6), and the skip toast must never sit on top of a decision button (finding 7).
 */

test.describe("DON'T BET undo window", () => {
  test.beforeAll(() => reseedDemo());

  test('a reload inside the undo window still records the skip', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPage(page, '/picks', 'Picks');
    const before = (await awaitingRecs()).length;
    expect(before).toBeGreaterThan(1);

    await awaitingCards(page).first().getByRole('button', { name: /don.?t bet/i }).click();
    await expect(page.getByText('Skipped. No bet placed.')).toBeVisible();
    await page.reload();

    await expect.poll(async () => (await awaitingRecs()).length, { timeout: 10_000 }).toBe(before - 1);
    await openPage(page, '/picks', 'Picks');
    await expect(awaitingCards(page)).toHaveCount(before - 1);
  });

  test('the undo window lasts about 10 seconds', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPage(page, '/picks', 'Picks');
    await awaitingCards(page).first().getByRole('button', { name: /don.?t bet/i }).click();
    const text = await page.locator('.rec-skipped__text').first().innerText();
    const secs = Number(/undo for (\d+) s/i.exec(text)?.[1]);
    expect(secs).toBeGreaterThanOrEqual(9);
    expect(secs).toBeLessThanOrEqual(10);
    // Put the pick back so later tests still have one.
    await page.getByRole('button', { name: 'Undo' }).first().click();
  });
});
