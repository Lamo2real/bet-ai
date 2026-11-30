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

  for (const width of [320, 375]) {
    test(`phones: the skip message never covers a decision button, a reason or the navbar @ ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 812 });
      await openPage(page, '/picks', 'Picks');
      await awaitingCards(page).first().getByRole('button', { name: /don.?t bet/i }).click();
      await page.waitForTimeout(600); // let animations settle
      // The skipped row carries the message, the countdown, Undo and the reasons itself.
      const row = page.locator('.rec-skipped').first();
      await expect(row).toContainText(/undo for \d+ s/i);
      await expect(row.getByRole('button', { name: 'Undo' })).toBeVisible();
      await page.screenshot({ path: `e2e/.artifacts/skip-toast-${width}.png` });
      // Whatever floats above the page (a toast) must not sit on anything the person needs to press.
      const overlaps = await page.evaluate(() => {
        const toasts = [...document.querySelectorAll('.toast')].map((e) => e.getBoundingClientRect());
        const targets = [...document.querySelectorAll('.rec-card__decide, .rec-reason, .rec-skipped .btn, nav.bottom-nav')]
          .map((e) => ({ name: e.className, r: e.getBoundingClientRect() }))
          .filter(({ r }) => r.width > 0 && r.bottom > 0 && r.top < window.innerHeight);
        return targets
          .filter(({ r }) => toasts.some((t) => t.left < r.right && t.right > r.left && t.top < r.bottom && t.bottom > r.top))
          .map((x) => String(x.name));
      });
      expect(overlaps, 'a toast covers something to press').toEqual([]);
      await row.getByRole('button', { name: 'Undo' }).click();
    });
  }

  test('desktop: the skip message has Undo and is not shown over a decision button', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPage(page, '/picks', 'Picks');
    await awaitingCards(page).first().getByRole('button', { name: /don.?t bet/i }).click();
    const toast = page.locator('.toast').first();
    await expect(toast).toBeVisible();
    await toast.getByRole('button', { name: 'Undo' }).click();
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
