import { expect, test } from '@playwright/test';
import { openPage } from './helpers';

test('System health shows plain words in Recent activity, never raw codes', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openPage(page, '/health', 'System health');
  const section = page.locator('section', { has: page.getByRole('heading', { name: 'Recent activity' }) });
  const text = await section.innerText();
  expect(text.length).toBeGreaterThan(40);
  expect(text, 'a raw code is visible').not.toMatch(/\b[A-Z]{2,}(?:_[A-Z]{2,})+\b/);
});
