import { expect, test } from '@playwright/test';
import { openPage, patchSettings } from './helpers';

/** Finding 14: plain, consistent words, glass instead of solid orange, and the custom picture notice. */

test.describe('names agree between the navigation and the page title', () => {
  for (const [width, nav] of [
    [1440, 'nav.sidebar'],
    [900, 'nav.nav-rail'],
  ] as const) {
    test(`Results and System health @ ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await openPage(page, '/', 'Home');
      for (const [label, h1] of [
        ['Results', 'Results'],
        ['System health', 'System health'],
      ] as const) {
        const link = page.locator(nav).getByRole('link', { name: label, exact: true });
        await link.scrollIntoViewIfNeeded();
        await link.click();
        await expect(page.locator('h1')).toHaveText(h1);
      }
    });
  }
});

test('demo accounts never ask for login details', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openPage(page, '/accounts', 'Accounts');
  const text = await page.locator('main').innerText();
  expect(text).not.toMatch(/Needs login details|Waiting for your account details|account details/i);
  expect(text).toContain('Demo account. Nothing to connect.');
});

test('Settings summaries use plain words, not "edge"', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page, '/settings', 'Settings');
  const text = await page.locator('main').innerText();
  expect(text).not.toMatch(/\bedge\b/i);
  expect(text).toContain("better than the bookmaker's price");
});

test('the paper mode chip and Review picks are glass, not solid orange', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openPage(page, '/', 'Home');
  const colours = await page.evaluate(() => {
    const pick = (sel: string) => {
      const el = document.querySelector(sel);
      return el ? getComputedStyle(el).backgroundColor : null;
    };
    return { chip: pick('.topbar__status .chip--accent'), cta: pick('.ov-hello__cta') };
  });
  expect(colours.chip, 'paper chip found').not.toBeNull();
  expect(colours.cta, 'Review picks found').not.toBeNull();
  for (const c of [colours.chip, colours.cta]) expect(c).not.toBe('rgb(255, 90, 31)');
});

test.describe('a custom picture is saved on this device only', () => {
  test.afterEach(async () => {
    await patchSettings({ appearance: { background: 'STRIPES' } });
  });

  test('the picker says so', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPage(page, '/settings/appearance/background', 'Settings');
    await expect(page.getByTestId('picture-local-note')).toContainText('Your picture and your colours are saved on this device only');
  });

  test('a one-time notice appears when the setting is CUSTOM but this device has no picture', async ({ page }) => {
    await patchSettings({ appearance: { background: 'CUSTOM' } });
    await page.setViewportSize({ width: 390, height: 844 });
    await openPage(page, '/', 'Home');
    const notice = page.getByTestId('custom-picture-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('not on this device');
    await page.screenshot({ path: 'e2e/.artifacts/custom-picture-notice-390.png' });
    // Choosing a picture goes to the picker, and the notice is gone for good.
    await notice.getByRole('link', { name: 'Choose a picture' }).click();
    await expect(page).toHaveURL(/\/settings\/appearance\/background/);
    await page.reload();
    await expect(page.getByTestId('custom-picture-notice')).toHaveCount(0);
  });

  test('the notice can be closed and stays closed', async ({ page }) => {
    await patchSettings({ appearance: { background: 'CUSTOM' } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPage(page, '/picks', 'Picks');
    const notice = page.getByTestId('custom-picture-notice');
    await expect(notice).toBeVisible();
    await notice.getByRole('button', { name: 'Close this message' }).click();
    await expect(notice).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('custom-picture-notice')).toHaveCount(0);
  });
});
