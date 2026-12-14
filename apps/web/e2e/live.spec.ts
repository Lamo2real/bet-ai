import { expect, test } from '@playwright/test';
import { openPage } from './helpers';

/** Live matches: quiet section heads, the role change entrance and its reduced-motion form. */

test('section heads are full-width bands, never shrink-wrapped pills', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openPage(page, '/live', 'Live matches');
  await expect(page.locator('main .f-section__titles')).toHaveCount(0);
  const heads = page.locator('main .band-section > .section-head');
  expect(await heads.count()).toBeGreaterThan(0);
  // Every match card still carries its DEMO chip.
  const cards = page.locator('main .live-card');
  const n = await cards.count();
  expect(n).toBeGreaterThan(0);
  for (let i = 0; i < n; i++) await expect(cards.nth(i).getByText('Demo', { exact: true })).toBeVisible();
});

test('a new role change rises in once and its rule draws; reduced motion only fades', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openPage(page, '/live', 'Live matches');
  const row = page.locator('main .live-role[data-enter]').first();
  await expect(row).toBeVisible();
  const full = await row.evaluate((el) => ({
    row: getComputedStyle(el).animationName,
    rule: getComputedStyle(el, '::before').animationName,
    iterations: getComputedStyle(el).animationIterationCount,
  }));
  expect(full.row).toBe('enter-rise');
  expect(full.rule).toBe('live-rule-draw');
  expect(full.iterations, 'nothing on Live loops').toBe('1');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  const reduced = await row.evaluate((el) => ({
    row: getComputedStyle(el).animationName,
    rule: getComputedStyle(el, '::before').animationName,
  }));
  expect(reduced.row, 'reduced motion is a fade with no movement').toBe('fade-only');
  expect(reduced.rule, 'the amber rule is simply there under reduced motion').toBe('none');
});
