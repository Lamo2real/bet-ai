import { expect, test } from '@playwright/test';
import { PAGES, awaitingCards, layoutFor, openPage } from './helpers';

/**
 * Small smoke subset that also runs in Firefox and WebKit (the `@cross` tag).
 * Two sizes: a phone (390x844) and a laptop (1440x900).
 */

const SIZES = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];

for (const size of SIZES) {
  test.describe(`cross-browser smoke ${size.width}x${size.height}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(size);
    });

    test(`every page opens without sideways scroll and with the right navigation @cross (${size.width})`, async ({ page }) => {
      const layout = layoutFor(size.width);
      for (const def of PAGES) {
        await openPage(page, def.path, def.h1);
        const m = await page.evaluate(() => ({ s: document.scrollingElement!.scrollWidth, w: window.innerWidth }));
        expect(m.s, `${def.key} scrolls sideways`).toBeLessThanOrEqual(m.w + 1);
        if (layout === 'phone') {
          await expect(page.locator('nav.bottom-nav')).toBeVisible();
          await expect(page.locator('nav.sidebar')).toHaveCount(0);
        } else {
          await expect(page.locator('nav.sidebar')).toBeVisible();
          await expect(page.locator('nav.bottom-nav')).toHaveCount(0);
        }
      }
    });

    test(`picks: both decision buttons are big, labelled and the sheet opens @cross (${size.width})`, async ({ page }) => {
      await openPage(page, '/picks', 'Picks');
      const card = awaitingCards(page).first();
      await expect(card).toBeVisible();
      const accept = card.getByRole('button', { name: /accept bet/i });
      const decline = card.getByRole('button', { name: /don.?t bet/i });
      for (const btn of [accept, decline]) {
        await btn.scrollIntoViewIfNeeded();
        const box = (await btn.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x + box.width).toBeLessThanOrEqual(size.width + 1);
      }
      await accept.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(/paper/i);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toBeHidden();
    });

    test(`settings: search finds the bet size setting @cross (${size.width})`, async ({ page }) => {
      await openPage(page, '/settings', 'Settings');
      await page.getByLabel('Search settings').fill('bet size');
      await expect(page.getByText(/how to size each bet|biggest single bet/i).first()).toBeVisible();
    });
  });
}
