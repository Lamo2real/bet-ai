import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PAGES, layoutFor, openPage, awaitingCards } from './helpers';
import { WEB_ROOT } from './support/env.mjs';

/**
 * Every width from the brief, on every page: no sideways scroll, the right navigation for the
 * width, readable headings, big decision buttons, and a bottom bar that never hides content.
 */

// 402 is iPhone 17, 420 iPhone Air, 440 iPhone 17 Pro Max (CSS px).
const WIDTHS = [320, 360, 375, 390, 402, 414, 420, 430, 440, 480, 600, 768, 820, 834, 1024, 1180, 1280, 1366, 1440, 1536, 1728, 1920, 2560, 3840];

function heightFor(width: number): number {
  const layout = layoutFor(width);
  return layout === 'phone' ? 800 : layout === 'tablet' ? 1024 : 1000;
}

const VIEWPORTS = [
  ...WIDTHS.map((w) => ({ name: `${w}x${heightFor(w)}`, width: w, height: heightFor(w) })),
  { name: '844x390 landscape', width: 844, height: 390 },
  { name: '932x430 landscape', width: 932, height: 430 },
];

const SHOT_WIDTHS = new Set([375, 768, 1440, 1920]);
const SHOT_PAGES = new Set(['overview', 'picks', 'settings']);
const SHOT_DIR = join(WEB_ROOT, '..', '..', 'docs', 'reports', 'responsive', 'screenshots');

async function noSidewaysScroll(page: Page) {
  const m = await page.evaluate(() => ({
    scroll: document.scrollingElement!.scrollWidth,
    inner: window.innerWidth,
    bodyScroll: document.body.scrollWidth,
  }));
  expect(m.scroll, `page scrolls sideways (scrollWidth ${m.scroll} > innerWidth ${m.inner})`).toBeLessThanOrEqual(m.inner + 1);
  expect(m.bodyScroll, 'body is wider than the window').toBeLessThanOrEqual(m.inner + 1);
}

async function checkNavigation(page: Page, width: number, height: number) {
  const layout = layoutFor(width);
  const bottom = page.locator('nav.bottom-nav');
  const rail = page.locator('nav.nav-rail');
  const sidebar = page.locator('nav.sidebar');
  if (layout === 'phone') {
    await expect(bottom, 'phones need the bottom navbar').toBeVisible();
    await expect(sidebar, 'phones must not show a sidebar').toHaveCount(0);
    await expect(rail).toHaveCount(0);
    // Four tabs and More, all inside the window.
    const items = bottom.locator('.bottom-nav__item');
    await expect(items).toHaveCount(5);
    const box = await bottom.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
    expect(box!.y + box!.height).toBeLessThanOrEqual(height + 1);
    for (let i = 0; i < 5; i++) {
      const b = (await items.nth(i).boundingBox())!;
      expect(b.height, 'navbar tab is at least 44 px tall').toBeGreaterThanOrEqual(44);
      expect(b.width, 'navbar tab is at least 44 px wide').toBeGreaterThanOrEqual(44);
    }
  } else if (layout === 'tablet') {
    await expect(rail, 'tablets show the compact rail').toBeVisible();
    await expect(bottom).toHaveCount(0);
    await expect(sidebar).toHaveCount(0);
    // Every destination is reachable, even when the window is short (landscape): scroll the last one in.
    const last = rail.getByRole('link').last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
  } else {
    await expect(sidebar, 'desktops show the sidebar').toBeVisible();
    await expect(bottom).toHaveCount(0);
    await expect(rail).toHaveCount(0);
    const last = sidebar.getByRole('link').last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
  }
}

async function checkHeadings(page: Page) {
  const clipped = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('h1, h2, h3')]
      .filter((el) => el.offsetParent !== null || getComputedStyle(el).position === 'fixed')
      .filter((el) => el.clientWidth > 1) // visually hidden headings are 1 px on purpose
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => `${el.tagName} "${(el.textContent ?? '').trim().slice(0, 40)}" ${el.scrollWidth}>${el.clientWidth}`),
  );
  expect(clipped, 'clipped headings').toEqual([]);
}

/** After scrolling to the very end, nothing in the page may sit under the bottom navbar. */
async function checkLastContentReachable(page: Page) {
  await page.evaluate(() => window.scrollTo(0, document.scrollingElement!.scrollHeight));
  await page.waitForTimeout(150);
  const res = await page.evaluate(() => {
    const nav = document.querySelector('nav.bottom-nav');
    if (!nav) return null;
    const navTop = nav.getBoundingClientRect().top;
    let maxBottom = 0;
    let who = '';
    for (const el of document.querySelectorAll<HTMLElement>('main *')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.position === 'fixed' || el.closest('[role="dialog"]')) continue;
      if (r.bottom > maxBottom) {
        maxBottom = r.bottom;
        who = `${el.tagName}.${el.className}`;
      }
    }
    return { navTop, maxBottom, who };
  });
  if (res) expect(res.maxBottom, `content (${res.who}) ends under the navbar`).toBeLessThanOrEqual(res.navTop + 1);
}

async function checkDecisionButtons(page: Page, width: number) {
  const card = awaitingCards(page).first();
  await expect(card, 'the DEMO seed should have at least one pick waiting').toBeVisible();
  const accept = card.getByRole('button', { name: /accept bet/i });
  const decline = card.getByRole('button', { name: /don.?t bet/i });
  for (const [label, btn] of [['ACCEPT BET', accept], ["DON'T BET", decline]] as const) {
    await btn.scrollIntoViewIfNeeded();
    await btn.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await expect(btn, `${label} visible`).toBeVisible();
    const box = (await btn.boundingBox())!;
    expect(box.height, `${label} is at least 44 px tall`).toBeGreaterThanOrEqual(44);
    expect(box.width, `${label} is at least 44 px wide`).toBeGreaterThanOrEqual(44);
    expect(box.x, `${label} starts inside the window`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `${label} ends inside the window`).toBeLessThanOrEqual(width + 1);
    // Nothing (navbar, sticky bar) sits on top of the button centre.
    const covered = await btn.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return top && !el.contains(top) && !top.contains(el) ? `${top.tagName}.${top.className}` : null;
    });
    expect(covered, `${label} is covered by something`).toBeNull();
  }
}

for (const vp of VIEWPORTS) {
  test.describe(`viewport ${vp.name}`, () => {
    for (const def of PAGES) {
      test(`${def.key} @ ${vp.name}`, async ({ page }) => {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await openPage(page, def.path, def.h1);
        await noSidewaysScroll(page);
        await checkNavigation(page, vp.width, vp.height);
        await checkHeadings(page);
        if (def.key === 'picks') await checkDecisionButtons(page, vp.width);
        await checkLastContentReachable(page);
        await noSidewaysScroll(page);

        if (SHOT_WIDTHS.has(vp.width) && vp.height === heightFor(vp.width) && SHOT_PAGES.has(def.key)) {
          mkdirSync(SHOT_DIR, { recursive: true });
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.screenshot({ path: join(SHOT_DIR, `${def.key}-${vp.width}.png`), fullPage: true });
        }
      });
    }
  });
}

/**
 * Phones: scrolling through the picks, only the card that is mostly in view has its decision bar stuck to the
 * bottom. The bar never floats over the header of another card.
 */
test('phone: one sticky decision bar at a time, never over another card @ 375x812', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openPage(page, '/picks', 'Picks');
  const cards = awaitingCards(page);
  expect(await cards.count()).toBeGreaterThan(1);
  const total = await page.evaluate(() => document.scrollingElement!.scrollHeight);
  const problems: string[] = [];
  let shotDone = false;
  for (let y = 0; y < total; y += 70) {
    await page.evaluate((top) => window.scrollTo(0, top), y);
    await page.waitForTimeout(90);
    const snap = await page.evaluate(() => {
      const vh = window.innerHeight;
      const cardEls = [...document.querySelectorAll<HTMLElement>('article.rec-card')];
      const info = cardEls.map((c, i) => {
        const bar = c.querySelector<HTMLElement>('.rec-card__decide')!;
        const r = c.getBoundingClientRect();
        const b = bar.getBoundingClientRect();
        return {
          i,
          top: r.top,
          bottom: r.bottom,
          sticky: getComputedStyle(bar).position === 'sticky',
          bar: { top: b.top, bottom: b.bottom },
          barOnScreen: b.bottom > 0 && b.top < vh,
        };
      });
      return { vh, info };
    });
    const stuck = snap.info.filter((c) => c.sticky && c.barOnScreen && c.bar.bottom > 0);
    if (stuck.length > 1) problems.push(`scroll ${y}: ${stuck.length} sticky bars on screen at once`);
    for (const c of snap.info) {
      // A bar must stay inside its own card.
      if (c.sticky && (c.bar.top < c.top - 1 || c.bar.bottom > c.bottom + 1)) problems.push(`scroll ${y}: card ${c.i} bar left its card`);
      // A stuck bar is never on top of the header of its own card (the bar belongs near the bottom of the card).
      if (c.sticky && c.barOnScreen && c.bar.top < c.top + 130) problems.push(`scroll ${y}: bar of card ${c.i} floats over its own header`);
      for (const other of snap.info) {
        if (other.i === c.i || !c.sticky || !c.barOnScreen) continue;
        // ... and not sit on the header (first 150 px) of a different card.
        if (c.bar.top < other.top + 150 && c.bar.bottom > other.top) problems.push(`scroll ${y}: bar of card ${c.i} covers the header of card ${other.i}`);
      }
    }
    if (!shotDone && snap.info.some((c) => c.top > 300 && c.top < 560) && snap.info.some((c) => c.top < 0)) {
      shotDone = true;
      await page.screenshot({ path: 'e2e/.artifacts/sticky-bars-375.png' });
    }
  }
  expect(problems, problems.slice(0, 8).join('\n')).toEqual([]);
});

/** Every filter on Picks shows its whole chosen text (no "All competition" cut off), from tablets to big screens. */
for (const width of [768, 1024, 1180, 1280, 1440, 1920]) {
  test(`picks filters are not clipped @ ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: heightFor(width) });
    await openPage(page, '/picks', 'Picks');
    const clipped = await page.evaluate(() => {
      const canvas = document.createElement('canvas').getContext('2d')!;
      return [...document.querySelectorAll<HTMLSelectElement>('.rec-filters select')].flatMap((sel) => {
        const cs = getComputedStyle(sel);
        canvas.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        const text = sel.options[sel.selectedIndex]?.text ?? '';
        const need = canvas.measureText(text).width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
        return need > sel.clientWidth + 1 ? [`"${text}" needs ${Math.round(need)} px but the box is ${sel.clientWidth} px`] : [];
      });
    });
    expect(clipped, 'filter text is cut off').toEqual([]);
    await noSidewaysScroll(page);
  });
}

/** Opening every part of a pick must never widen the page or hide ACCEPT BET (phones, tablets, desktops). */
for (const width of [320, 375, 768, 1440]) {
  test.describe(`expanded pick card @ ${width}`, () => {
    for (const summary of ['Why we picked this', 'What could go wrong', 'The numbers', 'Model details', 'all four']) {
      test(`${summary} open`, async ({ page }) => {
        await page.setViewportSize({ width, height: heightFor(width) });
        await openPage(page, '/picks', 'Picks');
        const card = awaitingCards(page).first();
        await expect(card).toBeVisible();
        const names = summary === 'all four' ? ['Why we picked this', 'What could go wrong', 'The numbers', 'Model details'] : [summary];
        for (const name of names) {
          const trigger = card.getByRole('button', { name: new RegExp(`^${name}`) });
          await trigger.scrollIntoViewIfNeeded();
          await trigger.click();
          await expect(trigger).toHaveAttribute('aria-expanded', 'true');
        }
        await noSidewaysScroll(page);
        const cardBox = (await card.boundingBox())!;
        expect(cardBox.x + cardBox.width, 'card ends inside the window').toBeLessThanOrEqual(width + 1);
        await checkDecisionButtons(page, width);
        await noSidewaysScroll(page);
      });
    }
  });
}
