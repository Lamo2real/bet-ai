import { expect, test, type Locator, type Page } from '@playwright/test';
import { awaitingCards, openPage } from './helpers';

/**
 * Odds and amounts must read exactly: the decimal point and the thousands comma keep a positive width
 * and never sit under a neighbouring digit, so "6.65" can never read as "665". Checked on the pick
 * card's headline odds and stake, and in the ACCEPT BET summary (nothing is placed: Escape closes it).
 */
async function punctProblems(page: Page, scope: Locator): Promise<string[]> {
  await page.evaluate(() => document.fonts.ready);
  return scope.evaluateAll((roots) => {
    const problems: string[] = [];
    for (const root of roots) {
      // Measure every visible character with a range (TickFigure cells and FigureText text nodes alike).
      const boxes: { ch: string; left: number; right: number }[] = [];
      const walker = document.createTreeWalker(root.querySelector('[aria-hidden="true"]') ?? root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.textContent ?? '';
        const parent = n.parentElement;
        if (parent?.classList.contains('tick-figure__old')) continue;
        for (let i = 0; i < text.length; i += 1) {
          const r = document.createRange();
          r.setStart(n, i);
          r.setEnd(n, i + 1);
          const b = r.getBoundingClientRect();
          boxes.push({ ch: text[i]!, left: b.left, right: b.right });
        }
      }
      boxes.forEach((b, i) => {
        if ((b.ch === '.' || b.ch === ',') && b.right - b.left < 1) problems.push(`"${b.ch}" has no width in ${root.textContent}`);
        const prev = boxes[i - 1];
        if (prev && b.left < prev.right - 0.5) problems.push(`"${b.ch}" overlaps "${prev.ch}" in ${root.textContent}`);
      });
    }
    return problems;
  });
}

test('the point and the comma never overlap a digit on the pick card or in the ACCEPT BET summary', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openPage(page, '/picks', 'Picks');
  const card = awaitingCards(page).first();
  await expect(card.locator('.rec-card__odds')).toBeVisible();
  expect(await punctProblems(page, card.locator('.rec-card__odds, .rec-card__money .rec-card__figure'))).toEqual([]);

  await card.getByRole('button', { name: /accept bet/i }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const figures = dialog.locator('.accept-summary__figure');
  await expect(figures.first()).toBeVisible();
  expect(await punctProblems(page, figures)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});
