import { expect, test, type Page } from '@playwright/test';
import { openPage } from './helpers';

/**
 * Moving between tabs feels instant: the new page's content (not skeletons) is on screen within a
 * generous budget, with no view transition in the way, and a repeat visit asks the server for nothing
 * before it shows its cached lists. Budgets are loose on purpose (the dev server serves unbundled
 * modules, and CI machines are slow); the production numbers are in docs/PERFORMANCE.md.
 */

const TABS = ['/', '/picks', '/live', '/bets', '/accounts', '/performance', '/settings', '/health', '/help'];
/** First visit after the idle prefetch, and every visit after that. */
const FIRST_BUDGET_MS = 1_000;
const REPEAT_BUDGET_MS = 300;
/**
 * A tab clicked straight after the first page appears, before any prefetch (the dev server loads the
 * page's modules one by one, so this is looser than on the production build: 170 to 260 ms there,
 * docs/PERFORMANCE.md).
 */
const COLD_BUDGET_MS = 1_500;

interface Timing {
  contentMs: number | null;
  viewTransitions: number;
  apiBeforeContent: number;
  /** Other pages' own modules (not the one clicked, nor files it imports) fetched between the click and the content. */
  otherPagesBeforeContent: string[];
}

/** Clicks the navigation link to `to` and measures, in the page, how long until its content is painted. */
async function timeTab(page: Page, to: string, opts: { hover?: boolean; own?: string[] } = {}): Promise<Timing> {
  // A person points at the link before clicking it (that starts the prefetch).
  if (opts.hover !== false) await page.locator(`nav a[href="${to}"]`).first().hover();
  return page.evaluate(async ({ path, own }) => {
    const w = window as Window & { __vtCount?: number };
    const link = [...document.querySelectorAll<HTMLAnchorElement>('nav a')].find((a) => a.getAttribute('href') === path)!;
    const main = document.querySelector('main#main')!;
    for (const el of main.querySelectorAll('*')) el.setAttribute('data-old', '');
    const vtBefore = w.__vtCount ?? 0;
    performance.clearResourceTimings();
    const t0 = performance.now();
    link.click();
    const ready = () =>
      location.pathname === path &&
      !main.querySelector('[data-old], .skeleton, .skeleton-rec, .page-fallback, [aria-busy="true"], .f-slow') &&
      (main.textContent ?? '').trim().length > 40;
    let contentMs: number | null = null;
    while (performance.now() - t0 < 10_000) {
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
      if (ready()) {
        contentMs = performance.now() - t0;
        break;
      }
    }
    const before = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
      .filter((e) => contentMs !== null && e.startTime - t0 < contentMs);
    const api = before.filter((e) => e.name.includes('/v1/') && e.responseEnd - t0 <= contentMs!);
    const otherPages = before
      .map((e) => new URL(e.name).pathname)
      .filter((p) => /\/src\/pages\/\w+\/\w+Page\.tsx|\/assets\/\w+Page-/.test(p) && !own.some((o) => p.includes(o)));
    return { contentMs, viewTransitions: (w.__vtCount ?? 0) - vtBefore, apiBeforeContent: api.length, otherPagesBeforeContent: otherPages };
  }, { path: to, own: opts.own ?? [] });
}

test.describe('tab speed', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a tab clicked straight after the first page appears opens within budget, with nothing else loading', async ({ page }) => {
    await page.goto('/get-app');
    await expect(page.locator('main#main h1, main#main h2').first()).toBeVisible();
    // No hover and no wait: a person who taps Home at once. The idle prefetch has not started, so the
    // page's code is the only page code on the network.
    const t = await timeTab(page, '/', { hover: false, own: ['/pages/overview/', '/assets/OverviewPage-'] });
    console.log(`cold click to /: ${t.contentMs?.toFixed(0)} ms, other page code fetched: ${t.otherPagesBeforeContent.length}`);
    expect(t.contentMs, 'cold click to Home').not.toBeNull();
    expect(t.contentMs!).toBeLessThan(COLD_BUDGET_MS);
    expect(t.otherPagesBeforeContent, 'no other page code competes with the page that was clicked').toEqual([]);
  });

  test('every tab opens within budget, first visit and repeat, without a view transition', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as Window & { __vtCount?: number };
      const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
      const orig = doc.startViewTransition?.bind(document);
      if (orig) {
        doc.startViewTransition = (cb: () => void) => {
          w.__vtCount = (w.__vtCount ?? 0) + 1;
          return orig(cb);
        };
      }
    });
    await openPage(page, '/get-app');
    // Let the idle prefetch load every page's code and lists.
    await expect.poll(() => page.evaluate(() => performance.getEntriesByType('resource').filter((e) => e.name.includes('/v1/performance')).length), { timeout: 15_000 }).toBeGreaterThan(0);
    await page.waitForLoadState('networkidle');

    const report: string[] = [];
    for (const round of ['first', 'repeat'] as const) {
      for (const to of TABS) {
        const t = await timeTab(page, to);
        report.push(`${round} ${to}: ${t.contentMs?.toFixed(0)} ms, ${t.apiBeforeContent} API calls before content`);
        expect(t.contentMs, `${round} visit to ${to}`).not.toBeNull();
        expect(t.contentMs!, `${round} visit to ${to}`).toBeLessThan(round === 'first' ? FIRST_BUDGET_MS : REPEAT_BUDGET_MS);
        expect(t.viewTransitions, `tab change to ${to} runs no view transition`).toBe(0);
        if (round === 'repeat') expect(t.apiBeforeContent, `repeat visit to ${to} waits for no API call`).toBe(0);
      }
    }
    test.info().annotations.push({ type: 'timings', description: report.join('\n') });
    console.log(report.join('\n'));
  });
});
