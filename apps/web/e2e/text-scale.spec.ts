import { expect, test, type Page } from '@playwright/test';
import { PAGES, awaitingCards, openPage, patchSettings } from './helpers';

/**
 * Bigger text and zoom. The text size setting (130 percent), CSS page zoom and a browser-zoom
 * emulation (a smaller window with a higher pixel ratio, which is what 200 and 400 percent
 * zoom look like to the page) must never cause sideways scrolling or hide ACCEPT BET.
 */

test.describe.configure({ mode: 'serial' });

test.afterAll(async () => {
  await patchSettings({ appearance: { textScale: 100 } });
});

async function noSidewaysScroll(page: Page, label: string) {
  const m = await page.evaluate(() => ({ s: document.scrollingElement!.scrollWidth, w: window.innerWidth }));
  expect(m.s, `${label}: page scrolls sideways (${m.s} > ${m.w})`).toBeLessThanOrEqual(m.w + 1);
}

/** ACCEPT BET can be seen, is big enough, is not covered and opens the confirmation. */
async function acceptStaysUsable(page: Page) {
  const card = awaitingCards(page).first();
  await expect(card).toBeVisible();
  const accept = card.getByRole('button', { name: /accept bet/i });
  await accept.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await expect(accept).toBeVisible();
  const box = (await accept.boundingBox())!;
  expect(box.height, 'ACCEPT BET at least 44 px tall').toBeGreaterThanOrEqual(44);
  expect(box.x, 'ACCEPT BET inside the window (left)').toBeGreaterThanOrEqual(0);
  const inner = await page.evaluate(() => window.innerWidth);
  expect(box.x + box.width, 'ACCEPT BET inside the window (right)').toBeLessThanOrEqual(inner + 1);
  const covered = await accept.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return top && !el.contains(top) && !top.contains(el) ? `${top.tagName}.${top.className}` : null;
  });
  expect(covered, 'ACCEPT BET covered').toBeNull();
  await accept.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const action = dialog.getByRole('button', { name: /place paper bet/i });
  await expect(action).toBeVisible();
  const ab = (await action.boundingBox())!;
  expect(ab.x + ab.width).toBeLessThanOrEqual(inner + 1);
  const db = (await dialog.boundingBox())!;
  expect(db.y + db.height, 'sheet fits the window or scrolls inside itself').toBeGreaterThan(0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
}

for (const width of [375, 1280]) {
  test.describe(`text size 130% at ${width}px`, () => {
    test.beforeAll(async () => {
      await patchSettings({ appearance: { textScale: 130 } });
    });

    test(`the setting is applied and nothing scrolls sideways @ ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width < 768 ? 800 : 1000 });
      for (const def of PAGES) {
        await openPage(page, def.path, def.h1);
        await expect(page.locator('html')).toHaveAttribute('data-text-scale', '130');
        await noSidewaysScroll(page, def.key);
      }
    });

    test(`ACCEPT BET stays usable @ ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width < 768 ? 800 : 1000 });
      await openPage(page, '/picks', 'Picks');
      await acceptStaysUsable(page);
    });

    test(`text 130% plus CSS page zoom 150% @ ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width < 768 ? 800 : 1000 });
      await openPage(page, '/picks', 'Picks');
      await page.evaluate(() => {
        document.documentElement.style.zoom = '1.5';
      });
      await page.waitForTimeout(300);
      await noSidewaysScroll(page, 'picks with zoom');
      await acceptStaysUsable(page);
    });
  });
}

test.describe('browser zoom emulation (text at 130%)', () => {
  test.beforeAll(async () => {
    await patchSettings({ appearance: { textScale: 130 } });
  });

  // 1280 px wide window at 200% zoom is a 640 px page; at 400% (the WCAG reflow case) it is 320 px.
  for (const [name, width, height] of [
    ['1280 window at 200% zoom', 640, 400],
    ['1280 window at 400% zoom', 320, 256],
    ['375 phone at 200% zoom', 320, 400],
  ] as const) {
    test(`${name}`, async ({ browser, baseURL }) => {
      const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: width === 640 ? 2 : 4, baseURL });
      const page = await ctx.newPage();
      for (const def of PAGES) {
        await openPage(page, def.path, def.h1);
        await noSidewaysScroll(page, `${name} ${def.key}`);
      }
      await openPage(page, '/picks', 'Picks');
      await acceptStaysUsable(page);
      await ctx.close();
    });
  }
});
