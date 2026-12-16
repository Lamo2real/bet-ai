import { expect, test, type Page } from '@playwright/test';
import { demoId, rewriteJson, stopRewrites } from './intercept';
import { awaitingCards, getRec, listBets, openPage, reseedDemo } from './helpers';

/**
 * Picks that change while the page is open, in a real browser:
 * - a pick whose time runs out says "Ran out of time" in place and can no longer be accepted;
 * - new picks that arrive with a background refetch wait behind the "n new picks" notice, which never
 *   moves the cards the person is reading.
 * The DEMO seed has neither, so the real list is changed on the way to the page: an expiry time is
 * brought forward, or a copy of a pick is added under a new id with a made-up DEMO player.
 */

interface Rec {
  id: string;
  status: string;
  expiresAtUtc: string;
  player: { id: string; name: string; team: string };
  [key: string]: unknown;
}
interface ListBody {
  recommendations: Rec[];
}

const NEWCOMER = 'Ossian Vantberg';

function cardFor(page: Page, id: string) {
  return page.locator(`.rec-card-wrap[data-rec-id="${id}"]`);
}

/** Every POST the page sends to accept or reject a pick. */
function decisionPosts(page: Page): string[] {
  const posts: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && /\/v1\/recommendations\/[^/]+\/(accept|reject)$/.test(new URL(req.url()).pathname)) posts.push(req.url());
  });
  return posts;
}

test.describe('Picks that change while the page is open', () => {
  test.beforeAll(() => reseedDemo());
  test.afterEach(({ page }) => stopRewrites(page));

  for (const size of [
    { name: 'desktop', width: 1280, height: 900 },
    { name: 'phone', width: 390, height: 844 },
  ]) {
    test(`a pick that runs out of time says so in place and cannot be accepted @ ${size.name}`, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.clock.install();
      const posts = decisionPosts(page);

      let targetId = '';
      let expiresAt = '';
      let dropped = false;
      const list = await rewriteJson<ListBody>(page, '/v1/recommendations', (body) => {
        const awaiting = body.recommendations.filter((r) => r.status === 'AWAITING_USER');
        if (!targetId) {
          targetId = awaiting[0]!.id;
          // 90 seconds from now on the page's clock.
          expiresAt = new Date(Date.now() + 90_000).toISOString();
        }
        // After the deadline the server no longer lists it: the card must stay where it is anyway.
        if (dropped) body.recommendations = body.recommendations.filter((r) => r.id !== targetId);
        for (const r of body.recommendations) if (r.id === targetId) r.expiresAtUtc = expiresAt;
        return body;
      });

      await openPage(page, '/picks', 'Picks');
      const card = cardFor(page, targetId);
      await card.scrollIntoViewIfNeeded();
      await expect(card.getByRole('button', { name: /accept bet/i })).toBeEnabled();
      const box = await card.boundingBox();
      const scrollY = await page.evaluate(() => window.scrollY);

      // The deadline passes with the page open.
      await page.clock.fastForward('01:35');
      await expect(card.locator('.rec-card__ran-out')).toContainText('Ran out of time.');
      await expect(card.locator('article.rec-card')).toHaveAttribute('data-expired', '');
      await expect(card.getByRole('button', { name: /accept bet/i })).toHaveCount(0);
      await expect(card.getByRole('button', { name: /don.?t bet/i })).toHaveCount(0);
      await expect(card.locator('.rec-card__meta .is-expired')).toContainText('Ran out of time');
      // In place: the card has not moved and the page did not scroll.
      expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
      expect((await card.boundingBox())!.y).toBeCloseTo(box!.y, 0);
      // The other picks can still be decided.
      await expect(awaitingCards(page).filter({ hasNot: page.locator('.rec-card__ran-out') }).first().getByRole('button', { name: /accept bet/i })).toBeEnabled();

      // The server drops it at the next refetch: it stays, still saying it ran out, until a manual refresh.
      dropped = true;
      const seen = list.calls();
      await page.clock.fastForward('00:31');
      await list.waitForCall(seen);
      await expect(card.locator('.rec-card__ran-out')).toBeVisible();
      const pill = page.locator('.picks-held__pill');
      await expect(pill).toHaveText('Clear the pick that ran out of time');
      await pill.click();
      await expect(card).toHaveCount(0);

      // Nothing was sent for it: no intent, no decision, and on the server it still waits.
      expect(posts).toEqual([]);
      expect((await listBets()).filter((b) => b.recommendationId === targetId)).toEqual([]);
      expect((await getRec(targetId)).status).toBe('AWAITING_USER');
    });

    test(`new picks wait behind the notice, which never moves the card being read @ ${size.name}`, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.clock.install();

      let arrive = false;
      const list = await rewriteJson<ListBody>(page, '/v1/recommendations', (body) => {
        if (!arrive) return body;
        const base = body.recommendations.find((r) => r.status === 'AWAITING_USER')!;
        const copy = (n: number): Rec => ({
          ...structuredClone(base),
          id: demoId(900 + n),
          player: { ...base.player, id: demoId(950 + n), name: `${NEWCOMER} ${n}` },
        });
        // Two arrivals at the top of the server's order: shown in place, they would push every card down.
        body.recommendations.unshift(copy(1), copy(2));
        return body;
      });

      await openPage(page, '/picks', 'Picks');
      const cards = page.locator('main .picks-list > li');
      const count = await cards.count();
      expect(count).toBeGreaterThan(2);
      // The person is reading the second card.
      const reading = cards.nth(1);
      await reading.evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await page.evaluate(() => window.scrollBy(0, -120));
      const box = await reading.boundingBox();
      const scrollY = await page.evaluate(() => window.scrollY);
      const readingId = await reading.locator('.rec-card-wrap').getAttribute('data-rec-id');

      arrive = true;
      const seen = list.calls();
      await page.clock.fastForward('00:31');
      await list.waitForCall(seen);
      const pill = page.locator('.picks-held__pill');
      await expect(pill).toHaveText('2 new picks, show them');
      // Said once to screen readers.
      await expect(page.locator('.picks-feed > p[aria-live="polite"]')).toHaveText('2 new picks, show them.');

      // Nothing moved: same cards, same place, same scroll.
      await expect(cards).toHaveCount(count);
      await expect(page.getByText(NEWCOMER)).toHaveCount(0);
      expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
      const now = await reading.boundingBox();
      expect(now!.y).toBeCloseTo(box!.y, 0);
      expect(now!.height).toBeCloseTo(box!.height, 0);
      expect(await reading.locator('.rec-card-wrap').getAttribute('data-rec-id')).toBe(readingId);
      // The notice floats in a zero-height slot and covers no decision button.
      expect((await page.locator('.picks-held').boundingBox())!.height).toBe(0);
      const covered = await page.evaluate(() => {
        const p = document.querySelector('.picks-held__pill')!.getBoundingClientRect();
        return [...document.querySelectorAll('.rec-card__actions button')]
          .map((b) => b.getBoundingClientRect())
          .filter((r) => r.width > 0 && r.left < p.right && r.right > p.left && r.top < p.bottom && r.bottom > p.top).length;
      });
      expect(covered, 'the notice covers ACCEPT BET or DON\'T BET').toBe(0);

      // Pressing it shows them, at the top, and the notice goes.
      await pill.click();
      await expect(cards).toHaveCount(count + 2);
      await expect(page.locator('.rec-card__name', { hasText: `${NEWCOMER} 1` })).toBeVisible();
      await expect(pill).toHaveCount(0);
    });
  }
});
