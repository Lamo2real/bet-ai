import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { openPage } from './helpers';

/**
 * "A new version is ready": a newer build id at /version.json (served here by page.route) makes the
 * open app offer Update now and Later. The dev server runs with VITE_UPDATE_CHECK=on (playwright.config.ts).
 */
const TITLE = 'A new version is ready';

/** Every later request for /version.json answers with this build id. */
async function deploy(page: Page, buildId: string): Promise<void> {
  await page.unroute('**/version.json*');
  await page.route('**/version.json*', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Cache-Control': 'no-cache' }, body: JSON.stringify({ buildId }) }),
  );
}

/** The tab comes back into view: the app checks /version.json at once (no 5 minute wait). */
async function tabShown(page: Page): Promise<void> {
  const answered = page.waitForResponse((res) => res.url().includes('/version.json'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await answered;
}

/** Waits for the rise-in animation (it starts at 98 % scale) so boxes are the final size. */
async function settled(prompt: Locator): Promise<void> {
  await prompt.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
}

function overlaps(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

test.describe('new version pop-up', () => {
  test('phone 390x844: above the bottom bar, Later holds for this version, a later one shows again, Update now reloads', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openPage(page, '/');
    const prompt = page.getByRole('dialog', { name: TITLE });

    // The running build: nothing to offer.
    await tabShown(page);
    await expect(prompt).toHaveCount(0);

    await deploy(page, 'e2e-new-build-1');
    await tabShown(page);
    await expect(prompt).toBeVisible();
    await expect(prompt).toHaveAttribute('aria-modal', 'false');
    await expect(prompt.getByText('Update now to start using it.', { exact: false })).toBeVisible();
    await settled(prompt);

    const box = (await prompt.boundingBox())!;
    const nav = (await page.getByRole('navigation', { name: 'Main' }).boundingBox())!;
    expect(overlaps(box, nav), 'the bottom bar must not cover the pop-up').toBe(false);
    expect(box.y + box.height).toBeLessThanOrEqual(nav.y);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    for (const name of ['Later', 'Update now']) {
      const b = (await prompt.getByRole('button', { name }).boundingBox())!;
      expect(b.height, `${name} is at least 44 px tall`).toBeGreaterThanOrEqual(44);
      expect(b.width).toBeGreaterThanOrEqual(44);
    }
    await page.screenshot({ path: 'e2e/.artifacts/update-prompt-phone.png' });

    const axe = await new AxeBuilder({ page }).include('.update-prompt').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);

    await prompt.getByRole('button', { name: 'Later' }).click();
    await expect(prompt).toHaveCount(0);
    await tabShown(page);
    await expect(prompt).toHaveCount(0);

    await deploy(page, 'e2e-new-build-2');
    await tabShown(page);
    await expect(prompt).toBeVisible();

    await page.evaluate(() => {
      (window as unknown as { beforeUpdate?: boolean }).beforeUpdate = true;
    });
    await Promise.all([page.waitForEvent('load'), prompt.getByRole('button', { name: 'Update now' }).click()]);
    expect(await page.evaluate(() => (window as unknown as { beforeUpdate?: boolean }).beforeUpdate)).toBeUndefined();
    await expect(page.locator('h1')).toBeVisible();
  });

  test('phone 390x844: waits while a sheet is open and shows when it closes', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openPage(page, '/');
    await page.getByRole('button', { name: 'More' }).click();
    const sheet = page.getByRole('dialog', { name: 'More' });
    await expect(sheet).toBeVisible();

    await deploy(page, 'e2e-new-build-3');
    await tabShown(page);
    const prompt = page.getByRole('dialog', { name: TITLE });
    await expect(prompt).toHaveCount(0);

    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(prompt).toBeVisible();
  });

  test("phone 390x844: Update now waits while a DON'T BET can still be undone, and still reads in full", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openPage(page, '/picks', 'Picks');
    await deploy(page, 'e2e-new-build-skip-phone');
    await tabShown(page);
    const prompt = page.getByRole('dialog', { name: TITLE });
    await expect(prompt).toBeVisible();
    await settled(prompt);

    await page.getByRole('button', { name: /don.?t bet/i }).first().click();
    const update = prompt.getByRole('button', { name: 'Update now' });
    await expect(update).toHaveAttribute('aria-busy', 'true');
    // The label is not cut off next to the spinner.
    expect(await update.locator('.btn__label').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: 'e2e/.artifacts/update-prompt-busy-phone.png' });

    // Undo, so nothing is sent and the DEMO world stays as it was.
    await page.getByRole('article', { name: /^Skipped:/ }).first().getByRole('button', { name: 'Undo' }).click();
    await expect(update).not.toHaveAttribute('aria-busy', 'true');
  });

  // Phones from the responsive-ui-audit list; 390 x 844 is the one the problem was seen on.
  for (const size of [
    { width: 390, height: 844 },
    { width: 320, height: 568 },
    { width: 360, height: 780 },
    { width: 375, height: 812 },
    { width: 414, height: 896 },
    { width: 430, height: 932 },
    { width: 480, height: 854 },
  ]) {
    test(`phone ${size.width}x${size.height}: while a DON'T BET can be undone the pop-up never covers the reason chips or Undo`, async ({ page }) => {
      await page.setViewportSize(size);
      await openPage(page, '/picks', 'Picks');
      await deploy(page, `e2e-new-build-skip-chips-${size.width}`);
      await tabShown(page);
      const prompt = page.getByRole('dialog', { name: TITLE });
      await expect(prompt).toBeVisible();
      await settled(prompt);

      await page.getByRole('button', { name: /don.?t bet/i }).first().click();
      const row = page.getByRole('article', { name: /^Skipped:/ }).first();
      await expect(row).toBeVisible();
      await expect(prompt).toHaveAttribute('data-compact', '');
      await expect(prompt.getByRole('button', { name: 'Update now' })).toHaveAttribute('aria-busy', 'true');

      const covered = async () => {
        await settled(prompt);
        const p = (await prompt.boundingBox())!;
        const nav = (await page.getByRole('navigation', { name: 'Main' }).boundingBox())!;
        expect(overlaps(p, nav), 'the bottom bar must not cover the pop-up').toBe(false);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.y + p.height).toBeLessThanOrEqual(size.height);
        expect(p.x + p.width).toBeLessThanOrEqual(size.width);
        const targets = [row.getByRole('button', { name: 'Undo' }), ...(await row.locator('.rec-reason').all())];
        expect(targets.length).toBeGreaterThan(1);
        const hit: string[] = [];
        for (const t of targets) {
          const b = await t.boundingBox();
          // Only what is on screen can be covered.
          if (b && b.y + b.height > 0 && b.y < size.height && overlaps(p, b)) hit.push((await t.innerText()).trim());
        }
        return hit;
      };

      expect(await covered(), 'the pop-up covers a reason chip or Undo').toEqual([]);
      // The update button still fits next to its spinner (or is dimmed at 320).
      const update = prompt.getByRole('button', { name: 'Update now' });
      expect(await update.locator('.btn__label').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect((await update.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: `e2e/.artifacts/update-prompt-skip-${size.width}.png` });

      // Scrolled so the row is near the top: still nothing covered.
      await row.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 80));
      await page.waitForTimeout(100);
      expect(await covered(), 'after scrolling, the pop-up covers a reason chip or Undo').toEqual([]);

      // Undo, so nothing is sent and the DEMO world stays as it was. The full card comes back.
      await row.getByRole('button', { name: 'Undo' }).click();
      await expect(prompt).not.toHaveAttribute('data-compact', '');
      await expect(prompt.getByRole('button', { name: 'Later' })).toBeVisible();
    });
  }

  for (const size of [
    { width: 1024, height: 768 },
    { width: 1280, height: 800 },
  ]) {
    test(`${size.width}x${size.height}: a DON'T BET toast stacks above the pop-up, and Update now waits for the Undo window`, async ({ page }) => {
      await page.setViewportSize(size);
      await openPage(page, '/picks', 'Picks');
      await deploy(page, `e2e-new-build-toast-${size.width}`);
      await tabShown(page);
      const prompt = page.getByRole('dialog', { name: TITLE });
      await expect(prompt).toBeVisible();
      await settled(prompt);

      await page.getByRole('button', { name: /don.?t bet/i }).first().click();
      const toast = page.locator('.toast').filter({ hasText: 'Skipped' });
      await expect(toast).toBeVisible();
      await toast.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));

      const t = (await toast.boundingBox())!;
      const p = (await prompt.boundingBox())!;
      expect(overlaps(t, p), 'the toast must not cover the pop-up').toBe(false);
      expect(t.y + t.height).toBeLessThanOrEqual(p.y);
      await expect(prompt.getByRole('button', { name: 'Update now' })).toHaveAttribute('aria-busy', 'true');
      await page.screenshot({ path: `e2e/.artifacts/update-prompt-toast-${size.width}.png` });

      // Undo, so nothing is sent and the DEMO world stays as it was.
      await toast.getByRole('button', { name: 'Undo' }).click();
      await expect(prompt.getByRole('button', { name: 'Update now' })).not.toHaveAttribute('aria-busy', 'true');
    });
  }

  test('desktop 1440x900: bottom right corner, Escape means Later', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPage(page, '/');
    await deploy(page, 'e2e-new-build-4');
    await tabShown(page);
    const prompt = page.getByRole('dialog', { name: TITLE });
    await expect(prompt).toBeVisible();
    await settled(prompt);

    const box = (await prompt.boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(440);
    expect(box.x + box.width).toBeGreaterThan(1440 - 64);
    expect(box.x + box.width).toBeLessThanOrEqual(1440);
    expect(box.y + box.height).toBeGreaterThan(900 - 64);
    expect(box.y + box.height).toBeLessThanOrEqual(900);
    await page.screenshot({ path: 'e2e/.artifacts/update-prompt-desktop.png' });

    // Keyboard: the person was elsewhere, so the pop-up did not take the focus.
    await expect(prompt.getByRole('button', { name: 'Update now' })).not.toBeFocused();
    await prompt.getByRole('button', { name: 'Update now' }).focus();
    await page.keyboard.press('Escape');
    await expect(prompt).toHaveCount(0);
  });
});
