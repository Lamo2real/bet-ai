import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { API_URL } from './support/env.mjs';
import { UNDO_WINDOW_MS } from '../src/components/features/recommendation/declineStore';
import { awaitingRecs, cardFor, getRec, listBets, openPage, patchSettings, setStopBetting } from './helpers';

/**
 * The money-safety journey on the real API in PAPER mode: accept, reject with undo, reject with a
 * reason, STOP BETTING, LIVE locked, and a custom background picture.
 */

test.describe.configure({ mode: 'serial' });

test.beforeEach(async () => {
  await setStopBetting(false);
});
test.afterAll(async () => {
  await setStopBetting(false);
  await patchSettings({ appearance: { background: 'STRIPES', backgroundDim: 30 } });
});


test('accept a pick in paper mode: Paper bet placed, and it shows up under Bets', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const before = await awaitingRecs();
  const rec = before[0]!;
  const betsBefore = await listBets();

  await openPage(page, '/picks', 'Picks');
  const card = cardFor(page, rec.id);
  await expect(card).toBeVisible();
  await expect(card).toContainText(rec.player.name);
  await card.getByRole('button', { name: /accept bet/i }).click();

  // Step 1: a plain question that says no real money is used.
  const sheet = page.getByRole('dialog');
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('Paper bet. No real money is used.');
  await sheet.getByRole('button', { name: 'Yes, place paper bet' }).click();

  // Step 2: the result.
  // The sheet says placed (its title names the dialog) only once the paper bookmaker accepted it.
  const placed = page.getByRole('dialog', { name: 'Paper bet placed' });
  await expect(placed).toBeVisible();
  await expect(placed.getByRole('status')).toContainText('No real money was used.');

  // The server really has one more paper bet for this pick, and the bookmaker accepted it.
  const betsAfter = await listBets();
  expect(betsAfter.length).toBe(betsBefore.length + 1);
  const bet = betsAfter.find((b) => b.recommendationId === rec.id)!;
  expect(bet.mode).toBe('PAPER');
  expect(['BOOKMAKER_ACCEPTED', 'SETTLED']).toContain(bet.state);

  await sheet.getByRole('link', { name: 'See my bets' }).click();
  await expect(page).toHaveURL(/\/bets$/);
  await expect(page.locator('h1')).toHaveText('My bets');
  await expect(page.getByText(`${rec.player.name}: ${rec.market.label}`).first()).toBeVisible();

  // The pick is no longer waiting.
  expect((await awaitingRecs()).some((r) => r.id === rec.id)).toBe(false);
});

test("DON'T BET with undo sends nothing", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const rec = (await awaitingRecs())[0]!;
  await openPage(page, '/picks', 'Picks');
  const card = cardFor(page, rec.id);
  await card.getByRole('button', { name: /don.?t bet/i }).click();

  const skipped = page.getByRole('article', { name: new RegExp(`Skipped: ${rec.player.name}`) });
  await expect(skipped).toBeVisible();
  await expect(skipped).toContainText('No bet placed.');
  await skipped.getByRole('button', { name: 'Undo' }).click();

  // The card is back with both buttons, and nothing was sent, even after the whole undo window.
  await expect(cardFor(page, rec.id).getByRole('button', { name: /accept bet/i })).toBeVisible();
  await page.waitForTimeout(UNDO_WINDOW_MS + 1_000);
  expect((await getRec(rec.id)).status).toBe('AWAITING_USER');
  expect((await listBets()).some((b) => b.recommendationId === rec.id)).toBe(false);
});

test("DON'T BET with a reason is sent and the pick is closed", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const rec = (await awaitingRecs())[0]!;
  await openPage(page, '/picks', 'Picks');
  await cardFor(page, rec.id).getByRole('button', { name: /don.?t bet/i }).click();

  const skipped = page.getByRole('article', { name: new RegExp(`Skipped: ${rec.player.name}`) });
  await expect(skipped).toBeVisible();
  const reason = skipped.getByRole('button', { name: 'Too risky' });
  await reason.click();
  await expect(reason).toHaveAttribute('aria-pressed', 'true');
  await skipped.getByRole('button', { name: 'Send now' }).click();
  await expect(skipped).toContainText('No bet placed.');
  await expect(skipped.getByRole('button', { name: 'Undo' })).toHaveCount(0);

  await expect.poll(async () => (await getRec(rec.id)).status, { timeout: 10_000 }).not.toBe('AWAITING_USER');
  expect((await listBets()).some((b) => b.recommendationId === rec.id)).toBe(false);
});

test('STOP BETTING blocks ACCEPT BET with a plain message, and turning it off unblocks', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const betsBefore = (await listBets()).length;
  await openPage(page, '/settings/money/stop', 'Settings');

  const stop = page.getByRole('switch', { name: 'Stop betting' });
  await expect(stop).toHaveAttribute('aria-checked', 'false');
  await stop.click();
  await expect(stop).toHaveAttribute('aria-checked', 'true');
  // Scoped to the settings line: the same words also appear briefly in the confirmation toast.
  await expect(page.locator('.st-fruit').getByText('Betting is STOPPED.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Betting stopped' })).toBeVisible();

  // On the picks page the decision is blocked and says why.
  await page.locator('nav[aria-label="Main"] a[href="/picks"]').click();
  await expect(page.locator('h1')).toHaveText('Picks');
  const card = page.locator('article.rec-card[data-status="AWAITING_USER"]').first();
  await expect(card).toBeVisible();
  await expect(card.getByRole('button', { name: /accept bet/i })).toBeDisabled();
  await expect(card).toContainText('Stop betting is on, so nothing can be placed.');
  await expect(card.getByRole('link', { name: /Change it in/ })).toBeVisible();
  expect((await listBets()).length).toBe(betsBefore);

  // Turn it off again: this one asks first.
  await page.goto('/settings/money/stop');
  const stop2 = page.getByRole('switch', { name: 'Stop betting' });
  await expect(stop2).toHaveAttribute('aria-checked', 'true');
  await stop2.click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('heading')).toHaveText('Allow betting again?');
  await dialog.getByRole('button', { name: 'Yes, allow betting' }).click();
  await expect(stop2).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByRole('button', { name: 'Betting stopped' })).toHaveCount(0);

  await page.locator('nav[aria-label="Main"] a[href="/picks"]').click();
  await expect(
    page.locator('article.rec-card[data-status="AWAITING_USER"]').first().getByRole('button', { name: /accept bet/i }),
  ).toBeEnabled();
});

test('LIVE (real money) is locked and cannot be chosen', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openPage(page, '/settings/money/mode', 'Settings');
  const live = page.getByRole('radio', { name: /Real money/ });
  await expect(live).toBeDisabled();
  await expect(page.getByText('Locked', { exact: true })).toBeVisible();
  await expect(page.getByText(/unlocks after a real bookmaker is connected and tested/)).toBeVisible();
  await expect(page.getByRole('radio', { name: /Paper/ })).toBeChecked();
  expect((await (await fetch(`${API_URL}/v1/settings`)).json()).money.mode).toBe('PAPER');
});

const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** A small valid RGB PNG with a diagonal colour gradient. */
function makePng(path: string, size = 160): void {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    const row = y * (size * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < size; x++) {
      raw[row + 1 + x * 3] = Math.round((x / size) * 255);
      raw[row + 2 + x * 3] = Math.round((y / size) * 255);
      raw[row + 3 + x * 3] = 160;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, png);
}

test('a custom background picture sits behind the app with a dim layer, and can be removed', async ({ page }) => {
  const file = join(FIXTURE_DIR, 'test-background.png');
  makePng(file);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openPage(page, '/settings/appearance/background', 'Settings');

  // Before: a built-in backdrop (canvas), a dim layer, no picture.
  await expect(page.locator('.bg__image')).toHaveCount(0);
  await expect(page.locator('.bg__dim')).toHaveCount(1);

  const chooser = page.waitForEvent('filechooser');
  await page.locator('button', { hasText: 'Choose a picture' }).click();
  await (await chooser).setFiles(file);

  // After: the picture is the backdrop and the dim layer is still on top of it.
  const img = page.locator('.bg__image');
  await expect(img).toHaveCount(1);
  await expect(img).toBeVisible();
  await expect(page.getByRole('radio', { name: /Your own picture/ })).toBeChecked();
  const layers = await page.evaluate(() => {
    const bg = document.querySelector('.bg') as HTMLElement;
    const image = bg.querySelector('.bg__image') as HTMLImageElement;
    const dim = bg.querySelector('.bg__dim') as HTMLElement;
    const kids = [...bg.children];
    return {
      fixed: getComputedStyle(bg).position,
      ariaHidden: bg.getAttribute('aria-hidden'),
      imageBeforeDim: kids.indexOf(image) < kids.indexOf(dim),
      dimOpacity: Number(getComputedStyle(dim).opacity),
      imageReady: image.complete && image.naturalWidth > 0,
      behindContent: Number(getComputedStyle(bg).zIndex) <= Number(getComputedStyle(document.querySelector('.shell')!).zIndex || 0),
    };
  });
  expect(layers.fixed).toBe('fixed');
  expect(layers.ariaHidden).toBe('true');
  expect(layers.imageReady).toBe(true);
  expect(layers.imageBeforeDim, 'dim layer is drawn above the picture').toBe(true);
  expect(layers.dimOpacity, 'dim layer darkens the picture').toBeGreaterThan(0);
  expect(layers.behindContent, 'backdrop is behind the app').toBe(true);
  // The radio turns on before the save answers: wait for the stored value.
  await expect
    .poll(async () => (await (await fetch(`${API_URL}/v1/settings`)).json()).appearance.background)
    .toBe('CUSTOM');

  // The picture is on every page (persisted on this device), and the heading is still there.
  await page.locator('nav[aria-label="Main"] a[href="/picks"]').click();
  await expect(page.locator('h1')).toHaveText('Picks');
  await expect(page.locator('.bg__image')).toHaveCount(1);

  // Remove it again (asks first).
  await page.goto('/settings/appearance/background');
  await page.getByRole('button', { name: 'Remove my picture' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('heading')).toHaveText('Remove your picture?');
  await dialog.getByRole('button', { name: 'Yes, remove it' }).click();
  await expect(page.locator('.bg__image')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove my picture' })).toHaveCount(0);
  await expect
    .poll(async () => (await (await fetch(`${API_URL}/v1/settings`)).json()).appearance.background)
    .toBe('STRIPES');
});

test('the accept sheet is blurred behind the stake and odds while it is still entering', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'needs the Chromium animation domain to slow the entrance');
  await page.setViewportSize({ width: 390, height: 844 });
  const betsBefore = (await listBets()).length;
  await openPage(page, '/picks', 'Picks');
  const card = page.locator('article.rec-card[data-status="AWAITING_USER"]').first();
  await expect(card).toBeVisible();

  // Slow every animation to a quarter so the entrance can be sampled half way through.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.25 });
  const sample = page.evaluate(
    () =>
      new Promise<{ state: string | null; opacity: number; ownBlur: boolean; liteBlur: boolean }>((resolve, reject) => {
        const t0 = performance.now();
        const tick = () => {
          const el = document.querySelector<HTMLElement>('.sheet[role="dialog"]');
          if (el) {
            const cs = getComputedStyle(el);
            const opacity = Number(cs.opacity);
            if (el.getAttribute('data-state') === 'entering' && opacity > 0.05 && opacity < 0.95) {
              const lite = el.querySelector(':scope > .lg__lite');
              resolve({
                state: el.getAttribute('data-state'),
                opacity,
                // The surface whose opacity animates must blur the page itself: a child layer under a
                // translucent parent sees nothing behind it, and the page would show sharp through the tint.
                ownBlur: (cs.backdropFilter || cs.getPropertyValue('-webkit-backdrop-filter')).includes('blur'),
                liteBlur: lite ? getComputedStyle(lite).backdropFilter.includes('blur') : false,
              });
              return;
            }
          }
          if (performance.now() - t0 > 5000) reject(new Error('the sheet was never seen half way through its entrance'));
          else requestAnimationFrame(tick);
        };
        tick();
      }),
  );
  await card.getByRole('button', { name: /accept bet/i }).click();
  const sheet = page.locator('.sheet[role="dialog"]');
  const mid = await sample;
  expect(mid.state).toBe('entering');
  expect(mid.opacity).toBeLessThan(0.95);
  expect(mid.ownBlur).toBe(true);
  expect(mid.liteBlur).toBe(false);

  await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 });
  await expect(sheet).toHaveAttribute('data-state', 'open');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  expect((await listBets()).length).toBe(betsBefore);
});
