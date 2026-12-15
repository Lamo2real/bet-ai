import { expect, test, type Locator, type Page } from '@playwright/test';
import { recordMotion, toastsAdded } from './intercept';
import { awaitingRecs, getRec, openPage, reseedDemo } from './helpers';

/**
 * DON'T BET double tap. The card stays on screen for the frame or two before the skip morph swaps in
 * the skipped row (with View Transitions the page is captured first), so a fast second tap can land on
 * the same button. It must create exactly one skip: one undo window, one message, one reject request.
 * Desktop says it with a toast; on phones the skipped row itself is the message and there is no toast.
 *
 * Two kinds of double tap per size: a real one (two presses through the input pipeline, as a person
 * does it) and the worst case, two clicks in the same task, before React has drawn anything in between.
 */

function rejectPosts(page: Page): string[] {
  const posts: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && /\/v1\/recommendations\/[^/]+\/reject$/.test(new URL(req.url()).pathname)) posts.push(req.url());
  });
  return posts;
}

type Tap = (page: Page, button: Locator, touch: boolean) => Promise<void>;

/** Two presses at one spot through the real input pipeline. */
const realDoubleTap: Tap = async (page, button, touch) => {
  await button.scrollIntoViewIfNeeded();
  const box = (await button.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  if (touch) await Promise.all([page.touchscreen.tap(x, y), page.touchscreen.tap(x, y)]);
  else await page.mouse.dblclick(x, y);
};

/** Two clicks in one task: the second one comes before any re-render or morph. */
const sameTaskDoubleTap: Tap = async (_page, button) => {
  await button.evaluate((b: HTMLButtonElement) => {
    b.click();
    b.click();
  });
};

async function skipTwice(page: Page, tap: Tap, phone: boolean): Promise<void> {
  const posts = rejectPosts(page);
  const toastsBefore = await toastsAdded(page);
  const wrap = page.locator('.rec-card-wrap:has(article.rec-card[data-status="AWAITING_USER"])').first();
  const id = (await wrap.getAttribute('data-rec-id'))!;
  await tap(page, wrap.locator('article.rec-card').getByRole('button', { name: /don.?t bet/i }), phone);

  const row = page.locator(`.rec-card-wrap[data-rec-id="${id}"] .rec-skipped`);
  await expect(row).toBeVisible();
  await expect(page.locator('.rec-skipped')).toHaveCount(1);
  await expect(row.getByRole('button', { name: 'Undo' })).toBeVisible();
  // One undo window of about 10 seconds: the second tap did not start it again.
  const secs = Number(/undo for (\d+) s/i.exec(await row.locator('.rec-skipped__text').innerText())?.[1]);
  expect(secs).toBeGreaterThanOrEqual(9);
  expect(secs).toBeLessThanOrEqual(10);
  if (phone) {
    expect(await toastsAdded(page), 'phones say it in the skipped row, not in a toast').toBe(toastsBefore);
  } else {
    await expect(page.locator('.toast')).toHaveCount(1);
    await expect(page.locator('.toast')).toContainText('Skipped. No bet placed.');
    expect(await toastsAdded(page)).toBe(toastsBefore + 1);
  }

  // The window ends once: one reject request, and the pick is skipped on the server.
  await expect.poll(() => posts.length, { timeout: 15_000 }).toBe(1);
  await expect.poll(async () => (await getRec(id)).status, { intervals: [1_000] }).toBe('REJECTED');
  await expect(page.locator(`.rec-card-wrap[data-rec-id="${id}"] .rec-skipped`)).toHaveCount(0, { timeout: 15_000 });
  expect(posts).toHaveLength(1);
  if (!phone) {
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 15_000 });
    expect(await toastsAdded(page), 'no second toast').toBe(toastsBefore + 1);
  }
}

test.describe("DON'T BET double tap", () => {
  // Each test skips two picks for good: rebuild the DEMO world when it runs low.
  test.beforeEach(async () => {
    if ((await awaitingRecs()).length < 4) reseedDemo();
  });

  test('desktop, with View Transitions: a double click makes one skip and one toast', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await recordMotion(page);
    await openPage(page, '/picks', 'Picks');
    expect(await page.evaluate(() => typeof document.startViewTransition === 'function'), 'View Transitions available').toBe(true);
    await skipTwice(page, realDoubleTap, false);
    await skipTwice(page, sameTaskDoubleTap, false);
  });

  test.describe('phone', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

    test('a double tap makes one skip, and the skipped row (no toast) says it', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await recordMotion(page);
      await openPage(page, '/picks', 'Picks');
      await skipTwice(page, realDoubleTap, true);
      await skipTwice(page, sameTaskDoubleTap, true);
    });
  });
});
