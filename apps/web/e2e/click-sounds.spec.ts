import { expect, test, type Page } from '@playwright/test';
import { openPage } from './helpers';

/**
 * Click sounds in a real browser. The page's audio is not listened to: every tone that starts is noted by
 * its pitch (1200 Hz is the click, 150 Hz is one of the two buzzes of the fail sound).
 */
async function noteTones(page: Page) {
  await page.addInitScript(() => {
    const tones: number[] = [];
    (window as unknown as { tones: number[] }).tones = tones;
    const start = OscillatorNode.prototype.start;
    const set = AudioParam.prototype.setValueAtTime;
    const pitch = new WeakMap<AudioParam, number>();
    AudioParam.prototype.setValueAtTime = function (value, time) {
      pitch.set(this, value);
      return set.call(this, value, time);
    };
    OscillatorNode.prototype.start = function (when) {
      tones.push(pitch.get(this.frequency) ?? 0);
      return start.call(this, when);
    };
  });
}

/** The tones since the last call, after any late sound had time to start. */
async function heard(page: Page): Promise<number[]> {
  await page.waitForTimeout(250);
  return page.evaluate(() => (window as unknown as { tones: number[] }).tones.splice(0));
}

const CLICK = [1200];
const FAIL = [150, 150];

test('click, fail and mute @cross', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await noteTones(page);
  await openPage(page, '/settings/appearance/sounds', 'Settings');
  expect(await heard(page)).toEqual([]);

  // A link.
  const link = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /Picks/ }).first();
  await link.click();
  await expect(page).toHaveURL(/\/picks/);
  expect(await heard(page)).toEqual(CLICK);
  await page.goBack();

  // Turning sounds off is silent and kept after a reload. Turning them on is heard.
  const toggle = page.getByRole('switch', { name: 'Click sounds' });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await page.reload();
  await expect(toggle).not.toBeChecked();
  await toggle.press('Space');
  await expect(toggle).toBeChecked();
  expect(await heard(page)).toEqual(CLICK);

  // Real money is locked: only the fail sound.
  await openPage(page, '/settings/money/mode', 'Settings');
  await heard(page);
  await page.getByText('Real money', { exact: true }).first().click({ force: true });
  expect(await heard(page)).toEqual(FAIL);

  // Browsers send no click for a disabled button: the press itself must be heard.
  await page.evaluate(() => {
    const b = document.createElement('button');
    b.disabled = true;
    b.innerHTML = '<span>Off button</span>';
    b.style.cssText = 'position:fixed;inset:200px auto auto 200px;z-index:99999;padding:20px';
    document.body.append(b);
  });
  await page.mouse.click(230, 230);
  expect(await heard(page)).toEqual(FAIL);
});

test('a change the server refuses is heard once', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await noteTones(page);
  await openPage(page, '/settings/appearance/motion', 'Settings');
  await page.route('**/v1/settings', (route) =>
    route.request().method() === 'PATCH' ? route.fulfill({ status: 400, json: { message: 'No' } }) : route.continue(),
  );
  await page.getByText('Reduced', { exact: true }).first().click();
  await expect(page.getByText(/^Not saved/)).toBeVisible();
  const tones = await heard(page);
  // A quick answer replaces the click sound, a slower one follows it.
  expect(tones.filter((t) => t === 150)).toHaveLength(2);
});
