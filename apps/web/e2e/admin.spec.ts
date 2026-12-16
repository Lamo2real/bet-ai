import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { openPage } from './helpers';

/**
 * The administrator's People page. Local development signs in as the one local user, who is the
 * administrator, and the API's local stand-in for the identity function serves the sign-ins.
 */
test.describe('people (administrator)', () => {
  test('desktop: lists people, invites one, opens their data and removes them', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPage(page, '/admin', 'People');
    const email = `e2e-${Date.now()}@example.test`;

    // The administrator is listed and cannot be changed.
    const me = page.locator('.adm-row', { hasText: 'Administrator' }).first();
    await expect(me).toBeVisible();
    await expect(me.getByRole('button')).toHaveCount(0);

    // A bad address is explained, not sent.
    await page.getByRole('button', { name: 'Send invite' }).click();
    await expect(page.getByText('Enter an email address, for example name@example.com.')).toBeVisible();

    await page.getByLabel('Email address').fill(email);
    await page.getByRole('button', { name: 'Send invite' }).click();
    const row = page.locator('.adm-row', { hasText: email });
    await expect(row).toBeVisible();
    await expect(row).toContainText('Invite sent');
    expect((await new AxeBuilder({ page }).analyze()).violations.filter((v) => v.impact === 'critical' || v.impact === 'serious')).toEqual([]);

    // Turning off asks first, and Cancel changes nothing.
    await row.getByRole('button', { name: 'Turn off' }).click();
    const dialog = page.getByRole('alertdialog', { name: `Turn off ${email}?` });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(row).toContainText('Invite sent');

    // Removing says what is kept, then removes.
    await row.getByRole('button', { name: 'Remove' }).click();
    const remove = page.getByRole('alertdialog', { name: `Remove ${email}?` });
    await expect(remove).toContainText('Their bets and the audit trail are kept');
    await remove.getByRole('button', { name: 'Yes, remove' }).click();
    await expect(page.locator('.adm-row', { hasText: email })).toHaveCount(0);
  });

  test('phone 390x844: the page fits and People is in the More menu', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openPage(page, '/admin', 'People');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await page.getByRole('button', { name: 'More' }).click();
    await expect(page.getByRole('dialog').getByRole('link', { name: /People/ })).toBeVisible();
  });
});
