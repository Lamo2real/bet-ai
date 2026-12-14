import { expect, test } from '@playwright/test';
import { animationStarts, clearMotion, recordMotion, rewriteJson, stopRewrites } from './intercept';
import { openPage } from './helpers';

/**
 * System health in a real browser: a status icon draws itself when first shown and again only when that
 * status changes. The 30 second refetch with the same answer never redraws it. The feed status change
 * is made on the way to the page; the DEMO feed names stay as the API sends them.
 */

interface Feed {
  name: string;
  status: string;
  lastUpdateUtc: string | null;
}
interface HealthBody {
  status: string;
  feeds: Feed[];
}

const FEED_ROW = '.f-row';
test.afterEach(({ page }) => stopRewrites(page));


test('a feed status icon redraws once when its status changes, not on every refetch', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await recordMotion(page);
  await page.clock.install();

  let degrade = false;
  let feedName = '';
  const health = await rewriteJson<HealthBody>(page, '/v1/system/health', (body) => {
    const feed = body.feeds.find((f) => f.status === 'OK');
    if (!feed) throw new Error('the DEMO health answer has no working feed');
    feedName ||= feed.name;
    const mine = body.feeds.find((f) => f.name === feedName)!;
    if (degrade) mine.status = 'DEGRADED';
    return body;
  });

  await openPage(page, '/health', 'System health');
  const row = page.locator(`main ${FEED_ROW}`, { hasText: feedName });
  await expect(row.locator('.status-chip')).toContainText('Working');

  // First time shown in the tab: every status icon draws once.
  await expect.poll(async () => (await animationStarts(page, 'icon-draw', FEED_ROW)).length).toBeGreaterThan(0);
  const first = await animationStarts(page, 'icon-draw', FEED_ROW);
  expect(first.some((t) => t.includes(feedName))).toBe(true);

  // A refetch with the same answer: nothing redraws, anywhere on the page.
  await clearMotion(page);
  let seen = health.calls();
  await page.clock.fastForward('00:31');
  await health.waitForCall(seen);
  await expect(page.locator('.health-hero__time')).toBeVisible();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect(await animationStarts(page, 'icon-draw', 'main')).toEqual([]);

  // The feed slows down: its icon (now a warning sign) draws once, nothing else moves.
  degrade = true;
  seen = health.calls();
  await page.clock.fastForward('00:31');
  await health.waitForCall(seen);
  await expect(row.locator('.status-chip')).toContainText('Slow');
  await expect(row.locator('.status-chip')).toHaveClass(/status-chip--warning/);
  await expect.poll(async () => (await animationStarts(page, 'icon-draw', FEED_ROW)).length).toBeGreaterThan(0);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const changed = await animationStarts(page, 'icon-draw', 'main');
  const mine = (await animationStarts(page, 'icon-draw', FEED_ROW)).filter((t) => t.includes(feedName));
  expect(changed.length).toBeGreaterThan(0);
  // Every start on the page belongs to this feed's row: no hero icon and no other row redrew.
  expect(mine, `drew in this row: ${mine.join(' | ')}`).toHaveLength(changed.length);
  // One glyph: each of its strokes starts once.
  const strokes = await row.locator('.status-chip__icon svg :is(path, circle, line, polyline)').count();
  expect(changed).toHaveLength(strokes);

  // Another refetch with the new status: no redraw.
  await clearMotion(page);
  seen = health.calls();
  await page.clock.fastForward('00:31');
  await health.waitForCall(seen);
  await expect(row.locator('.status-chip')).toContainText('Slow');
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect(await animationStarts(page, 'icon-draw', 'main')).toEqual([]);
});

test('reduced motion: a status change swaps the icon with no draw', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await recordMotion(page);
  await page.clock.install();
  let degrade = false;
  let feedName = '';
  const health = await rewriteJson<HealthBody>(page, '/v1/system/health', (body) => {
    feedName ||= body.feeds.find((f) => f.status === 'OK')!.name;
    if (degrade) body.feeds.find((f) => f.name === feedName)!.status = 'DEGRADED';
    return body;
  });
  await openPage(page, '/health', 'System health');
  degrade = true;
  const seen = health.calls();
  await page.clock.fastForward('00:31');
  await health.waitForCall(seen);
  const row = page.locator(`main ${FEED_ROW}`, { hasText: feedName });
  await expect(row.locator('.status-chip')).toContainText('Slow');
  await expect(row.locator('.status-chip')).toHaveClass(/status-chip--warning/);
  // A draw was asked for (the chip carries the draw class); reduced motion is what keeps it still.
  await expect(row.locator('.status-chip')).toHaveClass(/status-chip--draw/);
  // Give a draw, had one been started for the new icon, a frame to begin before reading.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect(await animationStarts(page, 'icon-draw', 'main')).toEqual([]);
});
