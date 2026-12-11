import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { PAGES, awaitingCards, openPage, patchSettings } from './helpers';

/** Accessibility: structure, names, keyboard, focus, colour-independence, motion, plus axe as an extra. */

test.afterAll(async () => {
  await patchSettings({ appearance: { motion: 'SYSTEM' } });
});

for (const def of PAGES) {
  test.describe(`${def.key} page`, () => {
    test(`has one h1, a main landmark and navigation @ desktop`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await openPage(page, def.path, def.h1);
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(page.getByRole('main')).toHaveCount(1);
      await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(1);
      await expect(page.getByRole('banner')).toHaveCount(1);
      // Headings never skip a level by more than one (h1 then h2 ...).
      const levels = await page.evaluate(() => [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].map((h) => Number(h.tagName[1])));
      for (let i = 1; i < levels.length; i++) expect(levels[i]! - levels[i - 1]!, `heading order ${levels.join(',')}`).toBeLessThanOrEqual(1);
    });

    test(`has one h1 and the bottom navigation landmark @ phone`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await openPage(page, def.path, def.h1);
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(page.getByRole('main')).toHaveCount(1);
      await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(1);
    });

    test(`every button, link and field has an accessible name`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await openPage(page, def.path, def.h1);
      const unnamed = await unnamedControls(page);
      expect(unnamed, 'controls without a name').toEqual([]);
    });

    test(`axe finds no serious or critical problems (extra check)`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await openPage(page, def.path, def.h1);
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        // Contrast over a changing glass and canvas backdrop cannot be judged by axe; see the report.
        .disableRules(['color-contrast'])
        .analyze();
      // Known open issue (see the report): settings tree items carry a short aria-label over long visible content.
      const known = (v: (typeof results.violations)[number]) =>
        v.id === 'label-content-name-mismatch' && v.nodes.every((n) => n.target.join(' ').includes('role="treeitem"') || n.target.join(' ').startsWith('li[aria-label'));
      const serious = results.violations.filter((v) => (v.impact === 'serious' || v.impact === 'critical') && !known(v));
      expect(
        serious.map((v) => `${v.id}: ${v.help} (${v.nodes.length}) e.g. ${v.nodes[0]?.target.join(' ')}`),
      ).toEqual([]);
    });
  });
}

/** Controls with no accessible name (aria-label, labelled-by, text, alt, title or an associated label). */
async function unnamedControls(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const visible = (el: Element) => {
      const r = (el as HTMLElement).getBoundingClientRect();
      const cs = getComputedStyle(el);
      return cs.visibility !== 'hidden' && cs.display !== 'none' && (r.width > 0 || r.height > 0 || el.matches('input[type=file]'));
    };
    const nameOf = (el: Element): string => {
      const aria = el.getAttribute('aria-label');
      if (aria?.trim()) return aria.trim();
      const by = el.getAttribute('aria-labelledby');
      if (by) {
        const t = by
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' ')
          .trim();
        if (t) return t;
      }
      const labels = (el as HTMLInputElement).labels;
      if (labels && labels.length) {
        const t = [...labels].map((l) => l.textContent ?? '').join(' ').trim();
        if (t) return t;
      }
      const alt = [...el.querySelectorAll('img[alt]')].map((i) => i.getAttribute('alt')).join(' ').trim();
      const text = (el.textContent ?? '').trim();
      return text || alt || el.getAttribute('title')?.trim() || '';
    };
    return [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=switch], [role=tab], [role=radio]')]
      .filter(visible)
      .filter((el) => !nameOf(el))
      .map((el) => `${el.tagName.toLowerCase()}.${(el as HTMLElement).className}`.slice(0, 80));
  });
}

test.describe('keyboard and focus', () => {
  test('the skip link is the first stop, becomes visible and moves focus to the content', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openPage(page, '/', 'Home');
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await expect(skip).toBeFocused();
    // The skip link slides in; it must end up fully on screen.
    await expect.poll(async () => (await skip.boundingBox())!.y, { timeout: 5000 }).toBeGreaterThanOrEqual(0);
    const box = (await skip.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(1000);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#main$/);
    await expect(page.locator('main')).toBeFocused();
  });

  for (const [name, width, height] of [
    ['desktop', 1440, 1000],
    ['phone', 390, 844],
  ] as const) {
    test(`a visible focus ring follows Tab on every stop @ ${name}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openPage(page, '/picks', 'Picks');
      const problems: string[] = [];
      for (let i = 0; i < 25; i++) {
        await page.keyboard.press('Tab');
        const info = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          if (!el || el === document.body) return null;
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          const nav = document.querySelector('nav.bottom-nav')?.getBoundingClientRect();
          const ring = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2;
          // Inputs inside a field wrapper show the ring on the wrapper (:focus-within).
          const wrap = el.closest('.select, .search, .money-input') as HTMLElement | null;
          const shadow = cs.boxShadow !== 'none' || (!!wrap && getComputedStyle(wrap).boxShadow !== 'none');
          const hiddenBehindNav = !el.closest('nav.bottom-nav') && !!nav && r.bottom > nav.top && r.top < nav.bottom;
          return { who: `${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 25)}"`, ring, shadow, hiddenBehindNav };
        });
        if (!info) continue;
        if (!info.ring && !info.shadow) problems.push(`${info.who}: no focus ring`);
        // The browser scrolls focused things into view; they must not end up under the floating navbar.
        if (info.hiddenBehindNav) {
          problems.push(`${info.who}: focused but under the bottom navbar`);
        }
      }
      expect(problems).toEqual([]);
    });
  }

  test('the whole accept journey works with the keyboard only', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openPage(page, '/picks', 'Picks');
    const accept = awaitingCards(page).first().getByRole('button', { name: /accept bet/i });
    await accept.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // Focus moved into the dialog, and Escape closes it without placing anything.
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(accept).toBeFocused();
  });
});

test.describe('nothing relies on colour alone', () => {
  test('ACCEPT BET and DON\'T BET both have an icon and words, and look different', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openPage(page, '/picks', 'Picks');
    const card = awaitingCards(page).first();
    const accept = card.getByRole('button', { name: /accept bet/i });
    const decline = card.getByRole('button', { name: /don.?t bet/i });
    for (const btn of [accept, decline]) {
      await expect(btn.locator('svg')).toHaveCount(1);
      expect(((await btn.innerText()) ?? '').trim().length).toBeGreaterThan(3);
    }
    await expect(accept).toHaveText(/Accept bet/i);
    await expect(decline).toHaveText(/Don.t bet/i);
    // Different fill and border treatment, not only a different hue.
    const style = async (b: typeof accept) =>
      b.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { bg: cs.backgroundColor, border: cs.borderTopWidth + cs.borderTopStyle, bgImage: cs.backgroundImage };
      });
    const a = await style(accept);
    const d = await style(decline);
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(d));
  });

  test('status chips carry an icon or a word, never only a colour', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openPage(page, '/bets', 'My bets');
    const chips = page.locator('.status-chip, .chip');
    const n = await chips.count();
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) {
      const text = ((await chips.nth(i).innerText()) ?? '').trim();
      expect(text.length, `chip ${i} has words`).toBeGreaterThan(0);
    }
  });
});

test.describe('reduced motion', () => {
  test('the device setting is respected', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openPage(page, '/', 'Home');
    const dur = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--dur-base').trim());
    expect(dur).toBe('0.01ms');
  });

  test('the in-app Reduced setting turns animation off even when the device allows it', async ({ page }) => {
    await patchSettings({ appearance: { motion: 'REDUCED' } });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openPage(page, '/', 'Home');
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced');
    const dur = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--dur-slow').trim());
    expect(dur).toBe('0.01ms');
    await patchSettings({ appearance: { motion: 'SYSTEM' } });
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'system');
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--dur-slow').trim())).toBe('380ms');
  });
});

/** Keyboard order on a phone: skip link, top bar, the page, and only then the bottom navbar. */
for (const def of PAGES.filter((p) => ['overview', 'picks', 'bets', 'settings'].includes(p.key))) {
  test(`tab order reaches the top bar and the page before the bottom navbar: ${def.key} @ 375`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await openPage(page, def.path, def.h1);
    const order = { skip: 0, header: 1, main: 2, nav: 3, other: 1.5 } as const;
    const seen: string[] = [];
    // The DEMO picks list grows with the seed date, so the page can hold well over a hundred
    // focusable controls. The cap only guards against an endless loop; the navbar ends the walk.
    for (let i = 0; i < 1000; i++) {
      await page.keyboard.press('Tab');
      const region = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return 'none';
        if (el.classList.contains('skip-link')) return 'skip';
        if (el.closest('header')) return 'header';
        if (el.closest('main')) return 'main';
        if (el.closest('nav')) return 'nav';
        return 'other';
      });
      if (region === 'none') break;
      seen.push(region);
      if (region === 'nav') break;
    }
    expect(seen[0], 'the first Tab stop is the skip link').toBe('skip');
    expect(seen.includes('header'), 'the top bar is reached').toBe(true);
    expect(seen.includes('main'), 'the page is reached').toBe(true);
    expect(seen[seen.length - 1], 'the navbar comes last').toBe('nav');
    for (let i = 1; i < seen.length; i++) {
      expect(order[seen[i] as keyof typeof order], `order ${seen.join(' > ')}`).toBeGreaterThanOrEqual(order[seen[i - 1] as keyof typeof order]);
    }
  });
}
