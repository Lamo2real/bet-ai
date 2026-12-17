import { expect, test } from '@playwright/test';
import { getSettings, openPage, patchSettings } from './helpers';

const SAFE_LIMITS = { maxStakePerBet: '10.00', maxOpenExposure: '50.00', maxDailyLoss: '25.00', maxBetsPerDay: 5 };

test.beforeEach(async () => {
  await patchSettings({ money: { limits: SAFE_LIMITS } });
});
test.afterAll(async () => {
  await patchSettings({ money: { limits: SAFE_LIMITS } });
});

test('phone: Field to Orchard to Tree with breadcrumbs and back', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page, '/settings', 'Settings');

  // Screen 1: the Field lists the four groups. No two-pane layout on a phone.
  const field = page.getByRole('navigation', { name: 'Settings groups' });
  await expect(field.getByRole('link')).toHaveCount(4);
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toHaveCount(0);

  // Screen 2: one Orchard.
  await field.getByRole('link', { name: /Money and safety/ }).click();
  await expect(page).toHaveURL(/\/settings\/money$/);
  const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(crumbs).toContainText('Settings');
  await expect(crumbs).toContainText('Money and safety');
  await expect(page.getByRole('heading', { level: 2, name: /Money and safety/ })).toBeVisible();

  // Screen 3: one Tree with the settings in it.
  await page.getByRole('navigation', { name: /Money and safety topics/ }).getByRole('link', { name: /^Limits/ }).click();
  await expect(page).toHaveURL(/\/settings\/money\/limits$/);
  await expect(crumbs).toContainText('Limits');
  await expect(page.getByLabel('Bets per day')).toBeVisible();

  // Back, one step at a time.
  await page.getByRole('link', { name: 'Back to Money and safety' }).click();
  await expect(page).toHaveURL(/\/settings\/money$/);
  await crumbs.getByRole('link', { name: 'Settings' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(field.getByRole('link')).toHaveCount(4);

  // The browser Back button works too.
  await page.goBack();
  await expect(page).toHaveURL(/\/settings\/money$/);
});

test('change a limit: Saved, the plain sentence updates, it survives a reload', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openPage(page, '/settings/money/limits', 'Settings');
  const bets = page.getByLabel('Bets per day');
  await expect(bets).toHaveValue('5');
  await expect(page.getByText('Up to 5 bets a day.')).toBeVisible();

  await bets.fill('8');
  await bets.press('Enter');
  const leaf = page.locator('#leaf-money-limits-maxBetsPerDay');
  await expect(leaf.getByText('Saved')).toBeVisible();
  await expect(leaf.getByText('Up to 8 bets a day.')).toBeVisible();

  await page.reload();
  await expect(page.getByLabel('Bets per day')).toHaveValue('8');
  await expect(page.getByText('Up to 8 bets a day.')).toBeVisible();
  expect((await getSettings()).money.limits.maxBetsPerDay).toBe(8);
});

test('invalid input is explained in plain words and nothing is saved', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openPage(page, '/settings/money/limits', 'Settings');
  const bets = page.getByLabel('Bets per day');
  await bets.fill('');
  await bets.press('Enter');
  await expect(page.locator('#leaf-money-limits-maxBetsPerDay').getByRole('alert')).toContainText(/whole number/i);
  expect((await getSettings()).money.limits.maxBetsPerDay).toBe(5);
});

test('search "bet size" finds the stake setting and jumps to it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openPage(page, '/settings', 'Settings');
  await page.getByLabel('Search settings').fill('bet size');
  const results = page.getByRole('list', { name: 'Matching settings' });
  await expect(results).toBeVisible();
  await expect(results.getByRole('button', { name: /How to size each bet/ })).toBeVisible();
  await expect(results.getByRole('button', { name: /Biggest single bet/ })).toBeVisible();
  await results.getByRole('button', { name: /How to size each bet/ }).click();
  await expect(page).toHaveURL(/\/settings\/money\/stake#leaf-money-stake-method/);
  await expect(page.locator('#leaf-money-stake-method')).toBeVisible();
});

test('search works on a phone and an unknown word gets a helpful message', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page, '/settings', 'Settings');
  const search = page.getByLabel('Search settings');
  await search.fill('zzzzqq');
  await expect(page.getByText(/Nothing matches/)).toBeVisible();
  await search.fill('bet size');
  await page.getByRole('list', { name: 'Matching settings' }).getByRole('button', { name: /Biggest single bet/ }).click();
  await expect(page).toHaveURL(/\/settings\/money\/limits#leaf-money-limits-maxStakePerBet/);
  await expect(page.locator('#leaf-money-limits-maxStakePerBet')).toBeVisible();
});

test('a dangerous change asks first; cancel keeps the old value, confirm saves', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openPage(page, '/settings/money/limits', 'Settings');
  const bets = page.getByLabel('Bets per day');
  await bets.fill('25');
  await bets.press('Tab');

  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading')).toHaveText('Allow more bets a day?');
  await expect(dialog).toContainText('25 bets a day is a lot. Are you sure?');
  await dialog.getByRole('button', { name: 'No, keep it as it is' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel('Bets per day')).toHaveValue('5');
  expect((await getSettings()).money.limits.maxBetsPerDay).toBe(5);

  await page.getByLabel('Bets per day').fill('25');
  await page.getByLabel('Bets per day').press('Tab');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Yes, raise the limit' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#leaf-money-limits-maxBetsPerDay').getByText('Saved')).toBeVisible();
  expect((await getSettings()).money.limits.maxBetsPerDay).toBe(25);
});

test('reset a branch to safe values', async ({ page }) => {
  await patchSettings({ money: { limits: { maxBetsPerDay: 12, maxStakePerBet: '20.00' } } });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openPage(page, '/settings/money/limits', 'Settings');
  await expect(page.getByLabel('Bets per day')).toHaveValue('12');

  await page.getByRole('button', { name: /Reset .Bets per day. to safe values/ }).click();
  const dialog = page.getByRole('alertdialog');
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole('button', { name: /^Yes/ }).click();
  }
  await expect(page.getByLabel('Bets per day')).toHaveValue('5');
  const limits = (await getSettings()).money.limits;
  expect(limits.maxBetsPerDay).toBe(5);
  // The other branch was not touched.
  expect(limits.maxStakePerBet).toBe('20.00');
});

test('pressing Enter in a limit field asks first and keeps the question open', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openPage(page, '/settings/money/limits', 'Settings');
  const bets = page.getByLabel('Bets per day');
  await bets.fill('25');
  await bets.press('Enter');
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  // The question stays until the person answers; Enter must not answer it for them.
  await page.waitForTimeout(800);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'No, keep it as it is' }).click();
  expect((await getSettings()).money.limits.maxBetsPerDay).toBe(5);
});

for (const width of [1440, 900]) {
  test(`${width === 1440 ? 'desktop' : 'tablet'}: two-pane Settings shows breadcrumbs (AC-132)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await openPage(page, '/settings/money/limits', 'Settings');
    const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
    await expect(crumbs).toBeVisible();
    await expect(crumbs).toContainText('Settings');
    await expect(crumbs).toContainText('Money and safety');
    await expect(crumbs.locator('[aria-current="page"]')).toHaveText('Limits');
    await crumbs.getByRole('link', { name: 'Money and safety' }).click();
    await expect(page).toHaveURL(/\/settings\/money$/);
  });
}
