import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { openPage, patchSettings } from './helpers';

/**
 * Command palette (Cmd or Ctrl+K): opens with the keyboard and the top bar trigger, searches pages and
 * settings, navigates, gives focus back on Escape, works as a bottom sheet on phones (from More) and
 * fades only under reduced motion. It never offers a bet action.
 */

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Search and go to' });
const box = (page: Page) => dialog(page).getByRole('combobox', { name: 'Search pages and settings' });

/**
 * The app picks Cmd or Ctrl the way the page sees the platform (the test device may report Windows
 * on a Mac host), so the test asks the page instead of using ControlOrMeta.
 */
async function pressModK(page: Page): Promise<void> {
  const isMac = await page.evaluate(() => {
    const data = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
    return /mac|iphone|ipad|ipod/i.test(data?.platform || navigator.platform || navigator.userAgent || '');
  });
  await page.keyboard.press(isMac ? 'Meta+k' : 'Control+k');
}

test.afterAll(async () => {
  await patchSettings({ appearance: { motion: 'SYSTEM' } });
});

test.describe('command palette', () => {
  test('opens with Ctrl or Cmd+K and with "/", and Escape gives focus back', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPage(page, '/', 'Home');
    const reviewPicks = page.getByRole('main').getByRole('link').first();
    await reviewPicks.focus();
    await pressModK(page);
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page)).toHaveAttribute('aria-modal', 'true');
    await expect(box(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(reviewPicks).toBeFocused();

    await page.keyboard.press('/');
    await expect(box(page)).toBeFocused();
    await expect(box(page)).toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
  });

  test('does not take Cmd or Ctrl+K or "/" from a text field', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPage(page, '/settings', 'Settings');
    const search = page.getByRole('main').getByRole('searchbox').or(page.getByRole('main').getByRole('textbox')).first();
    await search.click();
    await pressModK(page);
    await page.keyboard.type('/');
    await expect(dialog(page)).toHaveCount(0);
    await expect(search).toHaveValue('/');
  });

  test('opens from the trigger, searches, moves with the arrow keys and navigates', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPage(page, '/', 'Home');
    const trigger = page.getByRole('banner').getByRole('button', { name: 'Search' });
    await expect(trigger).toHaveAttribute('aria-keyshortcuts', /^(Meta|Control)\+K$/);
    await trigger.click();
    await expect(box(page)).toBeFocused();
    const options = dialog(page).getByRole('option');
    // Every page, then two motion and two glass choices.
    await expect(options.filter({ hasText: 'System health' })).toHaveCount(1);
    await expect(options.first()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowDown');
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
    const activeId = await options.nth(1).getAttribute('id');
    await expect(box(page)).toHaveAttribute('aria-activedescendant', activeId!);

    await box(page).fill('results');
    await expect(options.first()).toContainText('Results');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/performance$/);
    await expect(page.locator('h1')).toHaveText('Results');
    await expect(dialog(page)).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test('jumps to a single setting and never offers a bet action', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPage(page, '/', 'Home');
    await pressModK(page);
    for (const q of ['accept', 'bet', 'stake', 'stop', 'stop betting', 'pause', 'kill switch']) {
      await box(page).fill(q);
      const labels = await dialog(page).getByRole('option').locator('.palette__label').allTextContents();
      for (const l of labels) expect(l).not.toMatch(/accept bet|don.?t bet|place bet|stop betting/i);
    }
    // "stop" still finds other settings (the results have updated), but never the stop switch.
    await box(page).fill('stop');
    await expect(dialog(page).getByRole('option').filter({ hasText: 'Data stops coming' })).toHaveCount(1);
    await expect(dialog(page).getByRole('option').filter({ hasText: /stop betting/i })).toHaveCount(0);
    await box(page).fill('background');
    const settingsGroup = dialog(page).getByRole('group', { name: 'Settings' });
    await settingsGroup.getByRole('option').first().click();
    await expect(page).toHaveURL(/\/settings\/appearance\/[\w-]+#leaf-/);
    await expect(page.locator('h1')).toHaveText('Settings');
  });

  test('after a setting is chosen, a quick second Enter does not reopen the palette', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPage(page, '/', 'Home');
    await pressModK(page);
    await box(page).fill('background');
    await dialog(page).getByRole('group', { name: 'Settings' }).getByRole('option').first().click();
    // Focus waits on the main region, never on the top bar trigger, so this Enter does nothing.
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/settings\/appearance\/[\w-]+#leaf-/);
    await expect(dialog(page)).toHaveCount(0);
  });

  test('desktop: the top bar keeps its height with the trigger', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPage(page, '/', 'Home');
    await expect(page.getByRole('banner').getByRole('button', { name: 'Search' })).toBeVisible();
    // 101 since the page title is set in Instrument Serif (its line box is 1 px shorter than Geist's).
    expect(Math.round((await page.getByRole('banner').boundingBox())!.height)).toBe(101);
  });

  test('says when nothing matches, and passes axe while open', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPage(page, '/', 'Home');
    await page.getByRole('banner').getByRole('button', { name: 'Search' }).click();
    await expect(box(page)).toBeFocused();
    const results = await new AxeBuilder({ page })
      .include('.palette')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .disableRules(['color-contrast'])
      .analyze();
    const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(serious.map((v) => v.id)).toEqual([]);
    await box(page).fill('zzqqx');
    await expect(dialog(page).getByRole('option')).toHaveCount(0);
    await expect(dialog(page)).toContainText('Nothing matches “zzqqx”');
    // Tab stays inside: the field and Close.
    await page.keyboard.press('Tab');
    await expect(dialog(page).getByRole('button', { name: 'Close' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(box(page)).toBeFocused();
  });

  test('tablet: the trigger is the icon and the shortcut, and the top bar keeps its height', async ({ page }) => {
    await page.setViewportSize({ width: 834, height: 1112 });
    await openPage(page, '/', 'Home');
    const trigger = page.getByRole('banner').getByRole('button', { name: 'Search' });
    await expect(trigger).toBeVisible();
    const tb = await trigger.boundingBox();
    expect(tb!.height).toBeGreaterThanOrEqual(44);
    expect(Math.round((await page.getByRole('banner').boundingBox())!.height)).toBe(97);
    const overflow = await page.evaluate(() => document.scrollingElement!.scrollWidth - innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('phone: opens from More as a bottom sheet above the bar edge, and Close gives focus back to More', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openPage(page, '/', 'Home');
    await expect(page.getByRole('banner').getByRole('button', { name: 'Search' })).toHaveCount(0);
    const more = page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'More' });
    await more.click();
    await page.getByRole('dialog', { name: 'More' }).getByRole('button', { name: /Search/ }).click();
    await expect(box(page)).toBeFocused();
    const panel = page.locator('.palette');
    await expect(panel).toHaveAttribute('data-state', 'open');
    const r = (await panel.boundingBox())!;
    expect(Math.round(r.x)).toBe(16);
    expect(Math.round(390 - r.x - r.width)).toBe(16);
    expect(Math.round(844 - r.y - r.height)).toBe(16);
    await box(page).fill('help');
    await expect(dialog(page).getByRole('option').first()).toContainText('Help');
    await dialog(page).getByRole('button', { name: 'Close' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(more).toBeFocused();
  });

  test('reduced motion: the palette only fades (120 ms), nothing moves', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openPage(page, '/', 'Home');
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'system');
    await pressModK(page);
    const anim = await page.locator('.palette').evaluate((el) =>
      el.getAnimations().map((a) => {
        const effect = a.effect as KeyframeEffect;
        return {
          name: (a as CSSAnimation).animationName,
          duration: effect.getTiming().duration,
          moves: effect.getKeyframes().some((k) => k.transform !== undefined && k.transform !== 'none'),
        };
      }),
    );
    expect(anim.length).toBeGreaterThan(0);
    for (const a of anim) {
      expect(a.name).toBe('fade-only');
      expect(a.duration).toBe(120);
      expect(a.moves).toBe(false);
    }
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
  });

  test('a look-and-feel choice saves and can be undone', async ({ page }) => {
    await patchSettings({ appearance: { motion: 'SYSTEM' } });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPage(page, '/', 'Home');
    await pressModK(page);
    await box(page).fill('motion reduced');
    await expect(dialog(page).getByRole('option').first()).toContainText('Motion: reduced');
    await page.keyboard.press('Enter');
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced');
    await expect(page.getByText('Saved: Motion')).toBeVisible();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'system');
  });
});
