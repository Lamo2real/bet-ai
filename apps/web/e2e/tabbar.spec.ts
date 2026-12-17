import { expect, test, type Page } from '@playwright/test';
import { openPage } from './helpers';

/**
 * The phone tab bar on iPhone sizes, with the safe areas a Face ID iPhone reports (34 px under the
 * home indicator, 62 px for the Dynamic Island). Chromium has no notch, so the same values are set
 * on the tokens the CSS reads from env(safe-area-inset-*).
 */

const PHONES = [
  { name: 'iPhone 17', width: 402, height: 874 },
  { name: 'iPhone 17 Pro Max', width: 440, height: 956 },
  { name: 'iPhone Air', width: 420, height: 912 },
  { name: '375 phone', width: 375, height: 812 },
  { name: '320 phone', width: 320, height: 640 },
];

async function faceIdInsets(page: Page) {
  await page.addStyleTag({ content: ':root { --safe-top: 62px !important; --safe-bottom: 34px !important; }' });
}

async function checkBar(page: Page, width: number, height: number) {
  const bar = page.locator('nav.bottom-nav');
  await expect(bar).toBeVisible();
  const box = (await bar.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(15.5);
  expect(box.x + box.width).toBeLessThanOrEqual(width - 15.5);
  expect(box.height).toBe(60);
  expect(box.width).toBeLessThanOrEqual(448);
  // Above the home indicator (34 px) with the iOS gap: 26 px from the bottom edge.
  expect(Math.round(height - (box.y + box.height))).toBe(26);

  const tabs = bar.locator('.bottom-nav__item');
  await expect(tabs).toHaveCount(5);
  for (let i = 0; i < 5; i++) {
    const tab = tabs.nth(i);
    const b = (await tab.boundingBox())!;
    expect(b.width, 'tab is at least 44 px wide').toBeGreaterThanOrEqual(44);
    expect(b.height, 'tab is at least 44 px tall').toBeGreaterThanOrEqual(44);
    // Icons only: no visible text. The word is in a visually hidden span.
    const visibleText = await tab.evaluate((el) =>
      [...el.querySelectorAll('span')]
        .filter((s) => !s.closest('.visually-hidden') && !s.closest('.badge') && s.childElementCount === 0)
        .map((s) => s.textContent?.trim())
        .filter(Boolean),
    );
    expect(visibleText).toEqual([]);
    expect(await tab.getAttribute('title')).toBeNull();
  }
  for (const name of ['Home', 'Bets', 'Matches', 'More']) await expect(bar.getByRole(name === 'More' ? 'button' : 'link', { name, exact: true })).toBeVisible();
  await expect(bar.getByRole('link', { name: /^Picks/ })).toBeVisible();
}

test.describe('Phone tab bar on iPhone sizes', () => {
  for (const phone of PHONES) {
    test(`${phone.name} (${phone.width}x${phone.height}): icons only, 44 px targets, clear of the home indicator`, async ({ page }) => {
      await page.setViewportSize({ width: phone.width, height: phone.height });
      await openPage(page, '/', 'Home');
      await faceIdInsets(page);
      await checkBar(page, phone.width, phone.height);
      await expect(page.locator('nav.bottom-nav').getByRole('link', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page');

      // The last thing on the page scrolls clear of the bar.
      await page.evaluate(() => window.scrollTo(0, document.scrollingElement!.scrollHeight));
      const barTop = (await page.locator('nav.bottom-nav').boundingBox())!.y;
      const lastBottom = await page.evaluate(() => {
        const items = [...document.querySelectorAll('main *')].filter((el) => (el as HTMLElement).offsetParent !== null && el.getBoundingClientRect().height > 0);
        return Math.max(...items.map((el) => el.getBoundingClientRect().bottom));
      });
      expect(lastBottom, 'last content ends above the bar').toBeLessThanOrEqual(barTop);

      // The page title clears the Dynamic Island.
      await page.evaluate(() => window.scrollTo(0, 0));
      const h1 = (await page.locator('h1').boundingBox())!;
      expect(h1.y).toBeGreaterThanOrEqual(62);
    });
  }

  test('the current tab is marked three ways, not by colour alone', async ({ page }) => {
    await page.setViewportSize({ width: 402, height: 874 });
    await openPage(page, '/bets', 'My bets');
    const bets = page.locator('nav.bottom-nav').getByRole('link', { name: 'Bets', exact: true });
    await expect(bets).toHaveAttribute('aria-current', 'page');
    const home = page.locator('nav.bottom-nav').getByRole('link', { name: 'Home', exact: true });
    const strokes = await Promise.all([bets, home].map((l) => l.locator('svg').evaluate((s) => getComputedStyle(s).strokeWidth)));
    expect(parseFloat(strokes[0]!)).toBeGreaterThan(parseFloat(strokes[1]!));
    // The pill behind the current tab.
    await expect(page.locator('nav.bottom-nav .nav-pill')).toBeVisible();
  });

  test('More opens the glass sheet, traps focus, and Escape gives focus back to More', async ({ page }) => {
    await page.setViewportSize({ width: 402, height: 874 });
    await openPage(page, '/', 'Home');
    const more = page.locator('nav.bottom-nav').getByRole('button', { name: 'More' });
    await more.click();
    const sheet = page.getByRole('dialog', { name: 'More' });
    await expect(sheet).toBeVisible();
    for (const name of ['Accounts', 'Results', 'Settings', 'System health', 'Help']) await expect(sheet.getByRole('link', { name: new RegExp(`^${name}`) })).toBeVisible();
    // Focus moves in once the sheet has settled.
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      const inside = await page.evaluate(() => [!!document.activeElement?.closest('[role="dialog"]'), document.activeElement?.outerHTML.slice(0, 120)] as const);
      expect(inside[0], `focus left the sheet at tab ${i}: ${inside[1]}`).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(more).toBeFocused();
  });

  test('keyboard: every tab is reachable and the focus ring shows', async ({ page }) => {
    await page.setViewportSize({ width: 402, height: 874 });
    await openPage(page, '/', 'Home');
    const home = page.locator('nav.bottom-nav').getByRole('link', { name: 'Home', exact: true });
    await home.focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('nav.bottom-nav').getByRole('link', { name: /^Picks/ })).toBeFocused();
    const outline = await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle);
    expect(outline).not.toBe('none');
  });

  test('at 130 percent text the bar keeps its size and nothing overflows', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await openPage(page, '/', 'Home');
    await page.evaluate(() => document.documentElement.setAttribute('data-text-scale', '130'));
    const box = (await page.locator('nav.bottom-nav').boundingBox())!;
    expect(box.height).toBe(60);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
});

test.describe('200 percent text', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 402, height: 874 } });

  test('the bar keeps its size, every tab stays 44 or more, and the last content clears the bar', async ({ page }) => {
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => document.documentElement.style.setProperty('font-size', '200%', 'important'));
    });
    await openPage(page, '/bets', 'My bets');
    const bar = page.locator('nav.bottom-nav');
    const box = (await bar.boundingBox())!;
    expect(box.height).toBe(60);
    for (const tab of await bar.locator('.bottom-nav__item').all()) {
      const t = (await tab.boundingBox())!;
      expect(t.width).toBeGreaterThanOrEqual(44);
      expect(t.height).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(402);
    // Scrolled to the very end, the last thing in the page sits above the bar's top edge.
    await page.evaluate(() => window.scrollTo(0, document.scrollingElement!.scrollHeight));
    const lastBottom = await page.evaluate(() => {
      const main = document.getElementById('main')!;
      const all = [...main.querySelectorAll('*')].filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).position !== 'fixed');
      return Math.max(...all.map((el) => el.getBoundingClientRect().bottom));
    });
    const barTop = (await bar.boundingBox())!.y;
    expect(lastBottom).toBeLessThanOrEqual(barTop + 1);
  });
});

test.describe('Phone landscape uses the bar', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 874, height: 402 } });

  test('874 x 402 on a touch screen gets the tab bar, centred and capped', async ({ page }) => {
    await openPage(page, '/', 'Home');
    await expect(page.locator('nav.nav-rail')).toHaveCount(0);
    const box = (await page.locator('nav.bottom-nav').boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(448);
    expect(Math.abs(box.x + box.width / 2 - 874 / 2)).toBeLessThan(2);
  });
});

test.describe('Reduced motion', () => {
  test('the current tab changes at once, with no sliding pill', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 402, height: 874 });
    await openPage(page, '/', 'Home');
    await page.locator('nav.bottom-nav').getByRole('link', { name: 'Bets', exact: true }).click();
    await expect(page.locator('h1')).toHaveText('My bets');
    const bets = page.locator('nav.bottom-nav').getByRole('link', { name: 'Bets', exact: true });
    await expect(bets).toHaveAttribute('aria-current', 'page');
    // No pill element at all: the tab's own fill shows instead, and nothing animates in the bar.
    await expect(page.locator('nav.bottom-nav .nav-pill')).toHaveCount(0);
    expect(await bets.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
    expect(await page.locator('nav.bottom-nav').evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
  });
});
