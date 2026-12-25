import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { openPage } from './helpers';

/**
 * The administrator's People pages. Local development signs in as the one local user, who is the
 * administrator, and the API's local stand-in for the identity function serves the sign-ins.
 * Set SHOT_DIR to also save screenshots.
 */
const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone-402', width: 402, height: 874 },
  { name: 'phone-375', width: 375, height: 812 },
] as const;

async function serious(page: Page) {
  const res = await new AxeBuilder({ page }).analyze();
  return res.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').map((v) => `${v.id}: ${v.nodes[0]?.target}`);
}

const shot = async (page: Page, name: string) => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, `${name}.png`), fullPage: true });
};

for (const vp of VIEWPORTS) {
  test.describe(`people (administrator) at ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test('add, search, rename, turn off and on, delete', async ({ page }) => {
      await openPage(page, '/admin', 'People');
      const stamp = `${vp.name}-${Date.now()}`;
      const email = `e2e-${stamp}@example.test`;
      const name = `Nina ${stamp}`;
      const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

      // The administrator is listed, labelled, and has nothing to change from here.
      await expect(page.getByRole('list', { name: 'People' }).getByText('Administrator')).toBeVisible();
      expect(await overflow()).toBeLessThanOrEqual(0);
      await shot(page, `people-list-${vp.name}`);
      expect(await serious(page)).toEqual([]);

      // Add: mistakes are explained as you type and nothing is sent.
      await page.getByRole('button', { name: 'Add person' }).first().click();
      const form = page.getByRole('form', { name: 'Add a person' });
      await expect(form).toBeVisible();
      await form.getByRole('button', { name: 'Send email' }).click();
      await expect(form.getByText('Enter their name.')).toBeVisible();
      await expect(form.getByText('Enter their email address.')).toBeVisible();
      await form.getByLabel('Name', { exact: true }).fill(name);
      await form.getByLabel('Email address').fill('nope@');
      await form.getByLabel('Name', { exact: true }).click();
      await expect(form.getByText(/does not look like an email address/)).toBeVisible();
      await shot(page, `people-add-${vp.name}`);
      expect(await serious(page)).toEqual([]);
      await form.getByLabel('Email address').fill(email.toUpperCase());
      await form.getByRole('button', { name: 'Send email' }).click();
      const row = page.getByRole('list', { name: 'People' }).getByRole('listitem').filter({ hasText: email });
      await expect(row).toBeVisible();
      await expect(row).toContainText(name);
      await expect(row).toContainText('Invited');

      // Adding the same email again says so, in plain words.
      await page.getByRole('button', { name: 'Add person' }).first().click();
      await form.getByLabel('Name', { exact: true }).fill('Someone Else');
      await form.getByLabel('Email address').fill(email);
      await form.getByRole('button', { name: 'Send email' }).click();
      await expect(form.getByText('Someone with this email already has a sign-in.')).toBeVisible();
      await form.getByRole('button', { name: 'Cancel' }).click();
      await expect(form).toHaveCount(0);

      // Search and filter.
      await page.getByRole('searchbox', { name: 'Search people' }).fill(stamp);
      await expect(page.getByRole('list', { name: 'People' }).getByRole('listitem')).toHaveCount(1);
      await page.getByRole('searchbox', { name: 'Search people' }).fill('zzzz-nobody');
      await expect(page.getByText('No one matches')).toBeVisible();
      await page.getByRole('searchbox', { name: 'Search people' }).fill(stamp);

      // Open the person: rename in place.
      await row.getByRole('link').click();
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
      await expect(page.getByText(email, { exact: true })).toBeVisible();
      expect(await overflow()).toBeLessThanOrEqual(0);
      await shot(page, `person-${vp.name}`);
      expect(await serious(page)).toEqual([]);
      await page.getByRole('button', { name: `Rename ${name}` }).click();
      await page.getByLabel('Name', { exact: true }).fill(`${name} Jr`);
      await page.getByRole('button', { name: 'Save name' }).click();
      await expect(page.getByRole('heading', { name: `${name} Jr`, exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: `Rename ${name} Jr` })).toBeFocused();

      // Send the welcome email again.
      await page.getByRole('button', { name: `Send again to ${name} Jr` }).click();
      await expect(page.getByText(`Welcome email sent again to ${name} Jr`)).toBeVisible();

      // Turn off asks first; Cancel changes nothing; then turn off and on. Every step checks its own
      // outcome, so a failure here names the step that went wrong.
      const turnOff = page.getByRole('button', { name: `Turn off ${name} Jr` });
      const turnOn = page.getByRole('button', { name: `Turn on ${name} Jr` });
      const off = page.getByRole('alertdialog', { name: `Turn off ${name} Jr?` });
      const toastTitle = (text: string) => page.locator('.toast__title').filter({ hasText: text });
      // Register before the click: the sign-in service's answer to /enable or /disable.
      const signInAnswer = (action: 'enable' | 'disable') =>
        page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith(`/${action}`));

      await turnOff.click();
      await expect(off, 'the question opens').toBeVisible();
      await off.getByRole('button', { name: 'Cancel' }).click();
      await expect(off, 'Cancel closes the question').toBeHidden();
      await expect(turnOff, 'Cancel changes nothing').toBeVisible();

      await turnOff.click();
      await expect(off, 'the question opens again').toBeVisible();
      const disabled = signInAnswer('disable');
      await off.getByRole('button', { name: 'Yes, turn off' }).click();
      expect((await disabled).ok(), 'the disable request succeeds').toBe(true);
      await expect(off, 'the question closes after turning off').toBeHidden();
      await expect(toastTitle(`${name} Jr is turned off`), 'the turned off message').toBeVisible();
      await expect(turnOn, 'the button now offers Turn on').toBeVisible();
      await expect(page.getByText('Turned off').first()).toBeVisible();

      const enabled = signInAnswer('enable');
      await turnOn.click();
      expect((await enabled).ok(), 'the enable request succeeds').toBe(true);
      await expect(toastTitle(`${name} Jr is turned on`), 'the turned on message').toBeVisible();
      await expect(turnOff, 'the button offers Turn off again').toBeVisible();

      // Delete names the person and says what is kept.
      await page.getByRole('button', { name: `Delete ${name} Jr` }).click();
      const del = page.getByRole('alertdialog', { name: `Delete ${name} Jr?` });
      await expect(del).toContainText(email);
      await expect(del).toContainText('What is kept: their bets and the audit trail');
      await shot(page, `delete-confirm-${vp.name}`);
      expect(await serious(page)).toEqual([]);
      await del.getByRole('button', { name: 'Yes, delete' }).click();
      await expect(page.getByRole('heading', { name: 'People' }).first()).toBeVisible();
      await expect(page.getByRole('list', { name: 'People' }).getByText(email)).toHaveCount(0);
    });
  });
}

test('phone: People is in the More menu', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page, '/admin', 'People');
  await page.getByRole('button', { name: 'More' }).click();
  await expect(page.getByRole('dialog').getByRole('link', { name: /People/ })).toBeVisible();
});
