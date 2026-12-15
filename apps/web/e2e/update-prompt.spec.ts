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

/**
 * Waits for the rise-in animation (it starts at 98 % scale) so boxes are the final size.
 * The presence state can move from entering to open while the entry animation still runs (a slow CI
 * runner), which cancels it: `finished` then rejects with AbortError and the element is already at
 * rest. So a cancelled animation counts as settled, and the check repeats until nothing runs.
 */
async function settled(el: Locator): Promise<void> {
  await el.evaluate(async (node) => {
    for (let i = 0; i < 20; i += 1) {
      const running = node.getAnimations().filter((a) => a.playState === 'running' || a.pending);
      if (running.length === 0) return;
      await Promise.all(running.map((a) => a.finished.catch(() => undefined)));
    }
  });
}

/** Room the card keeps from the skipped row's buttons (PLACE_GAP in UpdatePrompt.tsx). */
const GAP = 8;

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

    const axe = await new AxeBuilder({ page }).include('.update-prompt').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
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
    test(`phone ${size.width}x${size.height}: while a DON'T BET can be undone the pop-up keeps clear of Undo, the reason chips and Send now at every scroll position`, async ({ page }) => {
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

      // Positions where the window is too short for the card to clear the row at either end.
      let blocked = 0;
      // Measured in the page, in one round trip per sweep: the whole sweep has to fit in the 10 second
      // Undo window, and a round trip per position is too slow on CI runners. Each position scrolls the
      // row to `at` (null: stay put), waits two frames for the card to settle, then measures.
      type Box = { x: number; y: number; width: number; height: number };
      type Measure = { p: Box; nav: Box; place: string | null; edge: { top: number; bottom: number }; targets: (Box & { name: string })[] };
      const measureAt = (positions: (number | null)[]) =>
        row.evaluate(async (rowEl, list) => {
          const box = (el: Element) => {
            const r = el.getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, height: r.height };
          };
          const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          const out: { at: number | null; moved: boolean; m: unknown }[] = [];
          for (const at of list) {
            let moved = true;
            if (at !== null) {
              window.scrollBy(0, rowEl.getBoundingClientRect().top - at);
              moved = Math.abs(rowEl.getBoundingClientRect().top - at) < 2;
              // The page cannot scroll this far (top or end of the list): that position does not exist.
              if (!moved) {
                out.push({ at, moved, m: null });
                continue;
              }
              await frame();
            }
            const card = document.querySelector('.update-prompt')!;
            const region = card.closest('.update-region')!;
            const edge = (name: string) => region.querySelector(`.update-region__edge[data-edge='${name}']`)!.getBoundingClientRect().top;
            out.push({
              at,
              moved,
              m: {
                p: box(card),
                nav: box(document.querySelector('nav[aria-label="Main"]')!),
                place: region.getAttribute('data-place'),
                edge: { top: edge('top'), bottom: edge('bottom') },
                // Every button of the row: Undo, the reason chips and, once a reason is picked, Send now.
                targets: [...rowEl.querySelectorAll('button')].map((t) => ({ name: (t.textContent ?? '').trim(), ...box(t) })),
              },
            });
          }
          return out;
        }, positions) as Promise<{ at: number | null; moved: boolean; m: Measure | null }[]>;
      const covered = (m: Measure) => {
        const { p, nav, place, edge, targets } = m;
        expect(overlaps(p, nav), 'the bottom bar must not cover the pop-up').toBe(false);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.y + p.height).toBeLessThanOrEqual(size.height);
        expect(p.x + p.width).toBeLessThanOrEqual(size.width);
        expect(targets.length).toBeGreaterThan(1);
        // The edge marker of the card's own place matches the card, so the other marker (where the
        // card would be at the other end of the window) can be trusted.
        if (place === 'top') expect(Math.abs(p.y - edge.top)).toBeLessThan(2);
        else expect(Math.abs(p.y + p.height - edge.bottom)).toBeLessThan(2);
        const other = place === 'top' ? { ...p, y: edge.bottom - p.height } : { ...p, y: edge.top };
        const near = (r: typeof p) => ({ ...r, y: r.y - GAP, height: r.height + 2 * GAP });
        const hit: string[] = [];
        let hitNear = 0;
        let otherNear = 0;
        for (const b of targets) {
          // Only what is on screen can be covered.
          if (b.height === 0 || b.y + b.height <= 0 || b.y >= size.height) continue;
          if (overlaps(p, b)) hit.push(b.name);
          if (overlaps(near(p), b)) hitNear += 1;
          if (overlaps(near(other), b)) otherNear += 1;
        }
        // The card never stays where it covers a button while the other end is clear, and never
        // covers more than it would there.
        expect(hitNear, `buttons covered at ${place}, compared with the other end`).toBeLessThanOrEqual(otherNear);
        if (hitNear > 0) blocked += 1;
        return hit;
      };

      await settled(prompt);
      const hitFirst = covered((await measureAt([null]))[0]!.m!);
      if (size.width >= 360) expect(hitFirst, 'the pop-up covers a reason chip or Undo').toEqual([]);
      // The update button still fits next to its spinner (or is dimmed at 320).
      const update = prompt.getByRole('button', { name: 'Update now' });
      expect(await update.locator('.btn__label').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect((await update.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: `e2e/.artifacts/update-prompt-skip-${size.width}.png` });

      // Scroll the row through the whole window in small steps (so also past the point where the card
      // switches between bottom and top): at no position may the card cover one of its buttons.
      const sweep = async (what: string) => {
        let checked = 0;
        const positions: number[] = [];
        for (let at = -120; at <= size.height - 60; at += 24) positions.push(at);
        for (const { at, moved, m } of await measureAt(positions)) {
          if (!moved) continue;
          const hit = covered(m!);
          // From 360 px up there is always a clear end. At 320 x 568 the sticky decide bar takes
          // 168 px, so a tall row can reach both ends: then the card covers the fewer (checked above).
          if (size.width >= 360) expect(hit, `${what}, row top at ${at} px: the pop-up covers a button of the skipped row`).toEqual([]);
          checked += 1;
        }
        expect(checked, 'the sweep reached several positions').toBeGreaterThan(3);
        if (size.width >= 360) expect(blocked).toBe(0);
      };
      await sweep('scrolled');

      // A reason picked: Send now appears under the chips and must not be covered either.
      await row.locator('.rec-reason').first().click();
      await expect(row.getByRole('button', { name: 'Send now' })).toBeVisible();
      await sweep('with Send now');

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
      await settled(toast);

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
