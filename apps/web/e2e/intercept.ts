import type { Page } from '@playwright/test';

/**
 * Tools for the motion and timing specs. The DEMO seed has no pick that runs out while a page is open,
 * no background arrivals and no feed that changes status, so these specs take the real API answer and
 * change it on the way to the page (page.route). Only fictional DEMO values are ever added.
 */

export interface Rewrite {
  /** How many GET answers were rewritten so far. */
  calls: () => number;
  /** Resolves once the answer count has passed `n`. */
  waitForCall: (n: number) => Promise<void>;
}

/**
 * Fetch the real JSON answer for GET requests on `pathname`, pass it through `change`, and hand the
 * result to the page. Answers that are not 2xx (for example the rate limit) go through unchanged.
 */
export async function rewriteJson<T>(page: Page, pathname: string, change: (body: T, call: number) => T): Promise<Rewrite> {
  let calls = 0;
  const waiters: { n: number; resolve: () => void }[] = [];
  await page.route(
    (url) => url.pathname === pathname,
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const res = await route.fetch();
      if (!res.ok()) return route.fulfill({ response: res });
      calls += 1;
      const body = change((await res.json()) as T, calls);
      await route.fulfill({ response: res, json: body });
      for (const w of waiters.filter((x) => calls > x.n)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve();
      }
    },
  );
  return {
    calls: () => calls,
    waitForCall: (n) => (calls > n ? Promise.resolve() : new Promise((resolve) => waiters.push({ n, resolve }))),
  };
}

/**
 * Call in afterEach of every spec that uses rewriteJson: a refetch can still be in flight when a test
 * ends, and its answer is gone by then. Unrouting with ignoreErrors lets it end quietly.
 */
export async function stopRewrites(page: Page): Promise<void> {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
}

/**
 * Record every CSS animation that starts (animationstart, captured on the document) and every toast
 * that is added. Read them with `animationStarts` and `toastsAdded`.
 */
export async function recordMotion(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __anims: { name: string; el: Element; pseudo: string }[]; __toasts: number };
    w.__anims = [];
    w.__toasts = 0;
    document.addEventListener(
      'animationstart',
      (e) => w.__anims.push({ name: e.animationName, el: e.target as Element, pseudo: e.pseudoElement }),
      true,
    );
    const watch = () =>
      new MutationObserver((records) => {
        for (const r of records)
          for (const n of r.addedNodes)
            if (n instanceof Element) w.__toasts += (n.matches('.toast') ? 1 : 0) + n.querySelectorAll('.toast').length;
      }).observe(document.documentElement, { childList: true, subtree: true });
    if (document.documentElement) watch();
    else document.addEventListener('DOMContentLoaded', watch);
  });
}

/** Forget what was recorded so far. */
export async function clearMotion(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __anims: unknown[] }).__anims.length = 0;
  });
}

/**
 * Animations named `name` that started since the last clear on an element inside `labelOf`, as the text
 * of that ancestor (for example a whole Live row). Elements that left the page count too; animations
 * elsewhere on the page (another page's entrance) are left out.
 */
export async function animationStarts(page: Page, name: string, labelOf: string): Promise<string[]> {
  return page.evaluate(
    ([n, sel]) =>
      (window as unknown as { __anims: { name: string; el: Element; pseudo: string }[] }).__anims
        .filter((a) => a.name === n && a.el.closest(sel) !== null)
        .map((a) => a.el.closest(sel)?.textContent?.trim() ?? ''),
    [name, labelOf] as const,
  );
}

export async function toastsAdded(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __toasts: number }).__toasts);
}

/** A fixed, made-up DEMO id, so a cloned row never collides with a seeded one. */
export function demoId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}
