import { expect, test, type Page } from '@playwright/test';
import { getSettings, openPage, patchSettings, reseedDemo } from './helpers';
import { brightPicture, busyPicture } from './support/png';

/**
 * Text must stay readable on ANY custom picture at the default darkening (30%).
 * A near-white picture and a black and white checkerboard are uploaded through the real picker.
 * For each piece of text we hide the letters, take a screenshot of the box and measure the real pixels
 * that sit behind them, then compute the WCAG contrast of the real text colour against them.
 */

const AA = 4.5;
const AA_LARGE = 3;

interface Target {
  name: string;
  selector: string;
  min: number;
}

/** Reads the real text colour of each match, hides all text, screenshots each box and measures the pixels behind it. */
async function measure(page: Page, selector: string): Promise<{ count: number; worst: number; detail: string }> {
  const locator = page.locator(selector);
  const count = await locator.count();
  const visible: number[] = [];
  for (let i = 0; i < count; i++) if (await locator.nth(i).isVisible()) visible.push(i);
  const results: { contrast: number; detail: string }[] = [];
  for (const i of visible.slice(0, 4)) {
    const el = locator.nth(i);
    await el.scrollIntoViewIfNeeded();
    await page.waitForTimeout(80);
    const colour = await el.evaluate((node) => getComputedStyle(node).color);
    const handle = await page.addStyleTag({
      content: '* { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; }',
    });
    await page.waitForTimeout(60);
    const box = (await el.boundingBox())!;
    const clip = {
      x: Math.max(0, Math.floor(box.x)),
      y: Math.max(0, Math.floor(box.y)),
      width: Math.max(1, Math.ceil(box.width)),
      height: Math.max(1, Math.ceil(box.height)),
    };
    const png = await page.screenshot({ clip });
    await handle.evaluate((s) => (s as Element).remove());
    const res = await page.evaluate(
      async ({ b64, colour }) => {
        const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
        const bmp = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(bmp, 0, 0);
        const data = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
        const lin = (v: number) => {
          const c = v / 255;
          return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
        };
        const lum = (r: number, g: number, b: number) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
        const m = /rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(colour)!;
        const lt = lum(Number(m[1]), Number(m[2]), Number(m[3]));
        const lums: number[] = [];
        for (let p = 0; p < data.length; p += 4) lums.push(lum(data[p]!, data[p + 1]!, data[p + 2]!));
        lums.sort((a, b) => a - b);
        // The worst pixels for light text are the brightest ones (95th percentile), for dark text the darkest.
        const bg = lt > 0.4 ? lums[Math.min(lums.length - 1, Math.floor(lums.length * 0.95))]! : lums[Math.floor(lums.length * 0.05)]!;
        const hi = Math.max(lt, bg);
        const lo = Math.min(lt, bg);
        return { contrast: (hi + 0.05) / (lo + 0.05), colour, bg, lt };
      },
      { b64: png.toString('base64'), colour },
    );
    results.push({ contrast: res.contrast, detail: `${selector}[${i}] text ${res.colour} on backdrop luminance ${res.bg.toFixed(3)} = ${res.contrast.toFixed(2)}:1` });
  }
  results.sort((a, b) => a.contrast - b.contrast);
  return { count: visible.length, worst: results[0]?.contrast ?? 0, detail: results.map((r) => r.detail).join('; ') };
}

const COMMON: Target[] = [
  { name: 'page title', selector: 'h1', min: AA_LARGE },
  { name: 'mode chips', selector: '.topbar__status .chip', min: AA },
];
/** The eyebrow over the title, on pages that have one (Home has none: it would only repeat the title). */
const EYEBROW: Target = { name: 'eyebrow', selector: '.topbar .eyebrow', min: AA };

const PAGES: { path: string; h1: string; targets: Target[] }[] = [
  {
    path: '/',
    h1: 'Home',
    targets: [
      ...COMMON,
      // The greeting became a context line (the date and when prices were checked).
      { name: 'context line', selector: '.ov-lead__context', min: AA },
      { name: 'summary', selector: '.ov-lead__headline', min: AA },
      { name: 'Review picks button', selector: '.ov-lead__cta', min: AA },
      { name: 'section title', selector: '.f-section__title', min: AA },
    ],
  },
  {
    path: '/picks',
    h1: 'Picks',
    targets: [
      ...COMMON,
      EYEBROW,
      { name: 'intro (summary)', selector: '.picks-head__summary', min: AA },
      { name: 'intro (hint)', selector: '.picks-head__hint', min: AA },
      { name: 'card competition line', selector: '.rec-card__competition', min: AA },
    ],
  },
  {
    path: '/live',
    h1: 'Live matches',
    targets: [
      ...COMMON,
      { name: 'intro', selector: '.live-intro', min: AA },
      { name: 'section description', selector: '.band-section .section-head__desc', min: AA },
    ],
  },
  {
    path: '/bets',
    h1: 'My bets',
    targets: [
      ...COMMON,
      EYEBROW,
      { name: 'intro', selector: '.bets-intro', min: AA },
      { name: 'tab (not selected)', selector: '.tabs__tab:not(.is-selected)', min: AA },
    ],
  },
  {
    path: '/settings/appearance/background',
    h1: 'Settings',
    targets: [...COMMON, EYEBROW, { name: 'breadcrumbs', selector: '.st-two__crumbs', min: AA }],
  },
];

const PICTURES = [
  { name: 'bright', make: brightPicture },
  { name: 'busy', make: busyPicture },
] as const;

test.describe('custom pictures keep text readable at the default darkening', () => {
  test.beforeAll(async () => {
    reseedDemo();
    await patchSettings({ appearance: { background: 'STRIPES', backgroundDim: 30 } });
  });
  test.afterAll(async () => {
    await patchSettings({ appearance: { background: 'STRIPES', backgroundDim: 30 } });
  });

  for (const pic of PICTURES) {
    test(`${pic.name} picture at dim 30`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: 1280, height: 900 });
      await openPage(page, '/settings/appearance/background', 'Settings');
      await page.locator('input[type="file"][aria-label="Choose a picture"]').setInputFiles({
        name: `${pic.name}.png`,
        mimeType: 'image/png',
        buffer: pic.make(),
      });
      await expect.poll(async () => (await getSettings()).appearance.background, { timeout: 15_000 }).toBe('CUSTOM');
      expect((await getSettings()).appearance.backgroundDim, 'the default darkening stays 30').toBe(30);
      await expect(page.locator('.bg[data-background="CUSTOM"]')).toBeVisible({ timeout: 10_000 });
      await expect(page.locator('.bg__image')).toBeVisible();

      // The slider says what happened.
      await expect(page.getByTestId('auto-dim-note')).toContainText('Auto-adjusted for a bright picture');
      const shownDim = Number(await page.locator('.bg').getAttribute('data-dim'));
      expect(shownDim, 'a bright picture is darkened more than the slider says').toBeGreaterThan(30);

      const failures: string[] = [];
      for (const def of PAGES) {
        await openPage(page, def.path, def.h1);
        await page.waitForTimeout(500);
        for (const t of def.targets) {
          const r = await measure(page, t.selector);
          expect(r.count, `${def.path}: nothing found for ${t.name} (${t.selector})`).toBeGreaterThan(0);
          if (r.worst < t.min) failures.push(`${def.path} ${t.name}: ${r.worst.toFixed(2)}:1 is below ${t.min}:1. ${r.detail}`);
        }
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: `e2e/.artifacts/custom-bg-${pic.name}-${def.path.replace(/\W+/g, '_')}.png` });
      }
      expect(failures, failures.join('\n')).toEqual([]);
    });
  }

  test('the person can keep their own darkening', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPage(page, '/settings/appearance/background', 'Settings');
    await page.locator('input[type="file"][aria-label="Choose a picture"]').setInputFiles({
      name: 'bright.png',
      mimeType: 'image/png',
      buffer: brightPicture(),
    });
    await expect(page.getByTestId('auto-dim-note')).toContainText('Auto-adjusted for a bright picture');
    const auto = Number(await page.locator('.bg').getAttribute('data-dim'));
    expect(auto).toBeGreaterThan(30);
    await page.getByRole('button', { name: 'Use my setting instead' }).click();
    await expect(page.locator('.bg')).toHaveAttribute('data-dim', '30');
    await expect(page.getByTestId('auto-dim-note')).toContainText('Using your setting');
    await page.getByRole('button', { name: 'Auto-adjust again' }).click();
    await expect(page.locator('.bg')).toHaveAttribute('data-dim', String(auto));
  });
});
