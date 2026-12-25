import { expect, test, type APIRequestContext } from '@playwright/test';
import { openPage } from './helpers';

/**
 * The brand mark in the browser and the installable desktop app: index.html links the favicon, the
 * Apple touch icon and the web app manifest; every file is served as the right type and size; the
 * manifest has what Chrome, Edge and Safari need to install bet-ai as an app.
 */

/** Width and height from a PNG's IHDR chunk. */
async function pngSize(request: APIRequestContext, url: string): Promise<{ type: string; width: number; height: number }> {
  const res = await request.get(url);
  expect(res.status(), `${url} is served`).toBe(200);
  const body = await res.body();
  expect(body.subarray(1, 4).toString('latin1'), `${url} is a PNG`).toBe('PNG');
  return { type: res.headers()['content-type'] ?? '', width: body.readUInt32BE(16), height: body.readUInt32BE(20) };
}

test.describe('brand icons and the desktop app', () => {
  test('index.html links the icons, the manifest and the theme colour', async ({ page }) => {
    await openPage(page, '/', 'Home');
    const head = page.locator('head');
    await expect(head.locator('link[rel="icon"][type="image/svg+xml"]')).toHaveAttribute('href', '/favicon.svg');
    await expect(head.locator('link[rel="icon"][href="/favicon.ico"]')).toHaveCount(1);
    await expect(head.locator('link[rel="icon"][type="image/png"]')).toHaveAttribute('href', '/favicon-32.png');
    await expect(head.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/apple-touch-icon.png');
    await expect(head.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
    await expect(head.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#07080b');
    await expect(head.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute('content', 'Edgeline');
    // No inline data URL favicon left over from the old mark.
    await expect(head.locator('link[rel="icon"][href^="data:"]')).toHaveCount(0);
  });

  test('the manifest makes bet-ai installable, and every icon it lists is served at its size', async ({ request }) => {
    const res = await request.get('/manifest.webmanifest');
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('application/manifest+json');
    const manifest = (await res.json()) as {
      name: string;
      short_name: string;
      start_url: string;
      scope: string;
      display: string;
      theme_color: string;
      background_color: string;
      icons: { src: string; sizes: string; type: string; purpose: string }[];
    };
    expect(manifest).toMatchObject({
      name: 'Edgeline',
      short_name: 'Edgeline',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      theme_color: '#07080b',
      background_color: '#07080b',
    });
    const purposes = manifest.icons.map((i) => `${i.purpose} ${i.sizes}`);
    expect(purposes).toEqual(expect.arrayContaining(['any 192x192', 'any 512x512', 'maskable 512x512', 'monochrome 512x512']));
    for (const icon of manifest.icons) {
      const [w, h] = icon.sizes.split('x').map(Number);
      const png = await pngSize(request, icon.src);
      expect(png.type, icon.src).toContain('image/png');
      expect([png.width, png.height], icon.src).toEqual([w, h]);
    }
  });

  test('the SVG favicon is served as SVG', async ({ request }) => {
    const svg = await request.get('/favicon.svg');
    expect(svg.status()).toBe(200);
    expect(svg.headers()['content-type']).toContain('image/svg+xml');
    expect(await svg.text()).toContain('#ff5a1f');
  });

  test('the SVG favicon is valid and renders in the browser (an XML error would leave the tab icon blank)', async ({ page }) => {
    await openPage(page, '/', 'Home');
    const width = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const img = new Image();
          img.onload = () => resolve(img.naturalWidth);
          img.onerror = () => resolve(0);
          img.src = '/favicon.svg';
        }),
    );
    expect(width).toBeGreaterThan(0);
  });

  test('the favicon PNG, the ICO and the Apple touch icon are served', async ({ request }) => {
    expect(await pngSize(request, '/favicon-32.png')).toMatchObject({ width: 32, height: 32 });
    expect(await pngSize(request, '/apple-touch-icon.png')).toMatchObject({ width: 180, height: 180 });

    const ico = await request.get('/favicon.ico');
    expect(ico.status()).toBe(200);
    const body = await ico.body();
    // ICO header: reserved 0, type 1 (icon), then the image count: 16, 32 and 48 px.
    expect([body.readUInt16LE(0), body.readUInt16LE(2), body.readUInt16LE(4)]).toEqual([0, 1, 3]);
  });

  test('the sidebar and the rail show the mark as a link home named "Edgeline, Home"', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPage(page, '/picks', 'Picks');
    const sidebar = page.getByRole('navigation', { name: 'Main' });
    const brand = sidebar.getByRole('link', { name: 'Edgeline, Home', exact: true });
    await expect(brand).toBeVisible();
    await expect(brand.locator('svg.brand-mark rect')).toHaveCount(2);
    await expect(brand).toContainText('Edgeline');
    // The mark is 16 px tall on whole-pixel modules, and its word sits on the 44 px link.
    const mark = (await brand.locator('svg.brand-mark').boundingBox())!;
    expect([mark.width, mark.height]).toEqual([18, 16]);
    expect((await brand.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await brand.click();
    await expect(page.locator('h1')).toHaveText('Home');

    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(page.locator('nav.nav-rail')).toBeVisible();
    const railBrand = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Edgeline, Home', exact: true });
    await expect(railBrand).toBeVisible();
    const railMark = (await railBrand.locator('svg.brand-mark').boundingBox())!;
    expect([railMark.width, railMark.height]).toEqual([27, 24]);
    // Whole pixels, so the 3 px modules stay crisp on a 1x screen (DESIGN_SYSTEM, Brand mark).
    expect(Number.isInteger(railMark.x) && Number.isInteger(railMark.y), `rail mark at ${railMark.x}, ${railMark.y}`).toBe(true);
  });
});
