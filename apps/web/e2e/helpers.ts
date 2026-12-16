import { expect, type Locator, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { API_URL, BACKEND_DIR, PG_DIR, findPython } from './support/env.mjs';

/**
 * Rebuilds the DEMO world against the running API's database, so picks are fresh again.
 * DEMO picks expire after about 30 minutes (shorter than a full run), so specs that run late call this first.
 */
export function reseedDemo(): void {
  const res = spawnSync(findPython(), ['-m', 'betai.seed.cli', '--reset'], {
    cwd: BACKEND_DIR,
    env: { ...process.env, STAGE: 'local', BETAI_LOCAL_PG_DIR: PG_DIR, DATABASE_URL: '' },
    encoding: 'utf8',
    timeout: 120_000,
  });
  if (res.status !== 0) throw new Error(`reseed failed: ${res.stderr || res.error?.message}`);
}

/** The eight pages the responsive and accessibility suites cover. */
export const PAGES = [
  { key: 'overview', path: '/', h1: 'Home' },
  { key: 'picks', path: '/picks', h1: 'Picks' },
  { key: 'bets', path: '/bets', h1: 'My bets' },
  { key: 'accounts', path: '/accounts', h1: 'Accounts' },
  { key: 'performance', path: '/performance', h1: 'Results' },
  { key: 'settings', path: '/settings', h1: 'Settings' },
  { key: 'health', path: '/health', h1: 'System health' },
  { key: 'help', path: '/help', h1: 'Help' },
] as const;

export type PageDef = (typeof PAGES)[number];

export const PHONE_MAX = 767;
export const DESKTOP_MIN = 1180;

export type Layout = 'phone' | 'tablet' | 'desktop';

export function layoutFor(width: number): Layout {
  if (width <= PHONE_MAX) return 'phone';
  if (width >= DESKTOP_MIN) return 'desktop';
  return 'tablet';
}

/** Opens a page and waits until its content (not the loading skeletons) is on screen. */
export async function openPage(page: Page, path: string, h1?: string): Promise<void> {
  await page.goto(path);
  await expect(page.locator('h1')).toBeVisible();
  if (h1) await expect(page.locator('h1')).toHaveText(h1);
  await waitForContent(page);
  // The API allows 300 requests a minute per client. A fast test run can touch that limit and the
  // page then shows its friendly error with "Try again". Wait out the minute window, like a person would.
  for (let attempt = 0; attempt < 4; attempt++) {
    // The shared error state, and the Settings page's own "could not be loaded" panel.
    const retry = page
      .locator('main .state:has(.state__icon--error), main .st-offline')
      .getByRole('button', { name: 'Try again' });
    if ((await retry.count()) === 0) break;
    await page.waitForTimeout(10_000);
    // The page may have retried on its own while we waited; only click if the button is still there.
    if ((await retry.count()) === 0) break;
    await retry.first().click().catch(() => undefined);
    await waitForContent(page);
  }
}

/** No loading placeholders left in the main area. */
export async function waitForContent(page: Page): Promise<void> {
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.locator('main .skeleton')).toHaveCount(0, { timeout: 20_000 });
}

/** The first pick card that can still be accepted. */
export function awaitingCards(page: Page): Locator {
  return page.locator('article.rec-card[data-status="AWAITING_USER"]');
}

export async function setViewport(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
}

// ---- Direct API helpers: put the shared database back to a known state. ----

async function api(path: string, init?: RequestInit): Promise<unknown> {
  let res: Response | undefined;
  for (let attempt = 0; attempt < 4 && !res; attempt++) {
    try {
      res = await fetch(`${API_URL}${path}`, {
        ...init,
        headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
      });
    } catch (err) {
      // A kept-alive socket can be reset right after the database was rebuilt: try again.
      if (attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  if (!res) throw new Error(`no response from ${path}`);
  // The API allows 300 requests a minute per client and the whole run (browser and helpers) shares
  // that window. A setup or clean-up call that meets the limit waits for it (up to a minute) instead
  // of failing and leaving a setting behind for the next spec. Each call is a plain read or an idempotent settings write.
  // The wait follows the API's Retry-After header (seconds), capped at 15 s a time, 60 s in all.
  for (let waited = 0; res.status === 429 && waited < 60_000; ) {
    const seconds = Number(res.headers.get('retry-after'));
    const ms = Math.min((Number.isFinite(seconds) && seconds > 0 ? seconds : 1) * 1000 + 250, 15_000);
    waited += ms;
    await new Promise((r) => setTimeout(r, ms));
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    });
  }
  if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${path} failed: ${res.status} ${await res.text()}`);
  return res.json();
}

export async function setStopBetting(stopped: boolean): Promise<void> {
  await api('/v1/stop', { method: 'POST', body: JSON.stringify({ stopped }) });
}

export async function resetAllSettings(): Promise<void> {
  const settings = (await api('/v1/settings')) as { money?: { globalStop?: boolean } };
  if (settings.money?.globalStop) await setStopBetting(false);
}

export async function getSettings(): Promise<Record<string, any>> {
  return (await api('/v1/settings')) as Record<string, any>;
}

export async function patchSettings(body: unknown): Promise<unknown> {
  return api('/v1/settings', { method: 'PATCH', body: JSON.stringify(body) });
}

export interface Rec {
  id: string;
  status: string;
  player: { name: string };
  market: { label: string };
  quote: { odds: string };
}

export async function awaitingRecs(): Promise<Rec[]> {
  const res = (await api('/v1/recommendations?status=AWAITING_USER')) as { recommendations: Rec[] };
  return res.recommendations;
}

export async function getRec(id: string): Promise<Rec & Record<string, any>> {
  return (await api(`/v1/recommendations/${id}`)) as Rec & Record<string, any>;
}

export async function listBets(): Promise<{ id: string; recommendationId: string; mode: string; state: string }[]> {
  return ((await api('/v1/bets')) as { bets: { id: string; recommendationId: string; mode: string; state: string }[] }).bets;
}
