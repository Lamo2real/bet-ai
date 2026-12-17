import { expect, test } from '@playwright/test';
import { openPage, patchSettings } from './helpers';

/** Finding 14: plain, consistent words, glass instead of solid orange, and the custom picture notice. */

test.describe('names agree between the navigation and the page title', () => {
  for (const [width, nav] of [
    [1440, 'nav.sidebar'],
    [900, 'nav.nav-rail'],
  ] as const) {
    test(`Results and System health @ ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await openPage(page, '/', 'Home');
      for (const [label, h1] of [
        ['Results', 'Results'],
        ['System health', 'System health'],
      ] as const) {
        const link = page.locator(nav).getByRole('link', { name: label, exact: true });
        await link.scrollIntoViewIfNeeded();
        await link.click();
        await expect(page.locator('h1')).toHaveText(h1);
      }
    });
  }
});

test('demo accounts never ask for login details', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openPage(page, '/accounts', 'Accounts');
  const text = await page.locator('main').innerText();
  expect(text).not.toMatch(/Needs login details|Waiting for your account details|account details/i);
  expect(text).toContain('Made-up demo accounts: nothing to connect and no money held.');
});

test('Settings summaries use plain words, not "edge"', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page, '/settings', 'Settings');
  const text = await page.locator('main').innerText();
  expect(text).not.toMatch(/\bedge\b/i);
  expect(text).toContain("better than the bookmaker's price");
});

test('the paper mode chip and Review picks are glass, not solid orange', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openPage(page, '/', 'Home');
  await expect(page.locator('.topbar__status .mode-chips__slot--mode')).toHaveText(/Paper mode/i);
  const colours = await page.evaluate(() => {
    const pick = (sel: string) => {
      const el = document.querySelector(sel);
      return el ? getComputedStyle(el).backgroundColor : null;
    };
    return { chip: pick('.topbar__status .mode-chips__slot--mode'), cta: pick('.ov-lead__cta') };
  });
  expect(colours.chip, 'paper chip found').not.toBeNull();
  expect(colours.cta, 'Review picks found').not.toBeNull();
  for (const c of [colours.chip, colours.cta]) expect(c).not.toBe('rgb(255, 90, 31)');
});

test.describe('the default backdrop is "Night lines" and calm', () => {
  test.afterEach(async () => {
    await patchSettings({ appearance: { background: 'STRIPES' } });
  });

  test('the picker names it in plain words, and text sits on it without a band', async ({ page }) => {
    await patchSettings({ appearance: { background: 'STRIPES' } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPage(page, '/settings/appearance/background', 'Settings');
    await expect(page.locator('.st-bg__name', { hasText: 'Night lines' })).toBeVisible();
    await expect(page.getByText(/Blue light stripes/)).toHaveCount(0);
    await expect(page.locator('html')).toHaveAttribute('data-backdrop', 'calm');
  });

  test('any other preset is busy, so the top bar gets one full-width band', async ({ page }) => {
    await patchSettings({ appearance: { background: 'CITY' } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPage(page, '/', 'Home');
    await expect(page.locator('html')).toHaveAttribute('data-backdrop', 'busy');
    const band = await page.locator('header.topbar').evaluate((el) => {
      // The fill and the blur are on the bar's ::after layer, never on the bar itself (see the next test).
      const layer = getComputedStyle(el, '::after');
      return {
        bg: layer.backgroundColor,
        layerWidth: Number.parseFloat(layer.width),
        width: el.getBoundingClientRect().width,
        main: document.querySelector('main')!.getBoundingClientRect().width,
      };
    });
    expect(band.bg, 'the band has a fill').not.toBe('rgba(0, 0, 0, 0)');
    expect(Math.abs(band.width - band.main), 'the band is as wide as the page, not a pill under the title').toBeLessThanOrEqual(1);
    expect(Math.abs(band.layerWidth - band.width), 'the fill covers the whole bar').toBeLessThanOrEqual(1);
  });

  test('on a busy backdrop section titles stay on the card\'s inner padding edge', async ({ page }) => {
    await patchSettings({ appearance: { background: 'CITY' } });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPage(page, '/', 'Home');
    await expect(page.locator('html')).toHaveAttribute('data-backdrop', 'busy');
    await expect(page.locator('.ov-pick').first()).toBeVisible();
    const pairs = await page.locator('.ov-desk > .f-section').evaluateAll((sections) =>
      sections.map((s) => {
        const left = (el: Element) => {
          const r = document.createRange();
          r.selectNodeContents(el);
          return r.getBoundingClientRect().left;
        };
        const card = s.querySelector('.f-panel')!;
        const pad = Number.parseFloat(getComputedStyle(card).paddingInlineStart);
        return { title: s.querySelector('.f-section__title')!.textContent, x: left(s.querySelector('.f-section__title')!), edge: card.getBoundingClientRect().left + pad };
      }),
    );
    expect(pairs.length).toBeGreaterThan(1);
    for (const p of pairs) expect(Math.abs(p.x - p.edge), `${p.title} starts on the card's inner edge`).toBeLessThanOrEqual(1);
  });

  test('on a busy backdrop the notifications panel still hides the page under it', async ({ page }) => {
    await patchSettings({ appearance: { background: 'CITY' } });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPage(page, '/', 'Home');
    await expect(page.locator('html')).toHaveAttribute('data-backdrop', 'busy');
    // backdrop-filter on the bar (or any ancestor of the panel) would make it a backdrop root, and the
    // panel's glass could then blur only the bar: the page text would show through the notifications.
    const roots = await page.locator('header.topbar').evaluate((el) => {
      const found: string[] = [];
      for (let n: Element | null = el; n && n !== document.documentElement; n = n.parentElement) {
        const s = getComputedStyle(n);
        const bf = s.backdropFilter || s.getPropertyValue('-webkit-backdrop-filter');
        if ((bf && bf !== 'none') || s.filter !== 'none' || Number(s.opacity) < 1) found.push(n.className || n.tagName);
      }
      return found;
    });
    expect(roots, 'no backdrop root between the page and the notifications panel').toEqual([]);
    await page.locator('.notif__button').click();
    const panel = page.locator('.notif__panel');
    await expect(panel).toBeVisible();
    // With no backdrop root above it, the panel's own blur reaches the page under it.
    const blur = await panel.evaluate((el) => getComputedStyle(el).backdropFilter);
    expect(blur, 'the panel blurs what is under it').toContain('blur');
  });
});

test.describe('a custom picture is saved on this device only', () => {
  test.afterEach(async () => {
    await patchSettings({ appearance: { background: 'STRIPES' } });
  });

  test('the picker says so', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPage(page, '/settings/appearance/background', 'Settings');
    await expect(page.getByTestId('picture-local-note')).toContainText('Your picture and your colours are saved on this device only');
  });

  test('a one-time notice appears when the setting is CUSTOM but this device has no picture', async ({ page }) => {
    await patchSettings({ appearance: { background: 'CUSTOM' } });
    await page.setViewportSize({ width: 390, height: 844 });
    await openPage(page, '/', 'Home');
    const notice = page.getByTestId('custom-picture-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('not on this device');
    await page.screenshot({ path: 'e2e/.artifacts/custom-picture-notice-390.png' });
    // Choosing a picture goes to the picker, and the notice is gone for good.
    await notice.getByRole('link', { name: 'Choose a picture' }).click();
    await expect(page).toHaveURL(/\/settings\/appearance\/background/);
    await page.reload();
    await expect(page.getByTestId('custom-picture-notice')).toHaveCount(0);
  });

  test('the notice can be closed and stays closed', async ({ page }) => {
    await patchSettings({ appearance: { background: 'CUSTOM' } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPage(page, '/picks', 'Picks');
    const notice = page.getByTestId('custom-picture-notice');
    await expect(notice).toBeVisible();
    await notice.getByRole('button', { name: 'Close this message' }).click();
    await expect(notice).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('custom-picture-notice')).toHaveCount(0);
  });
});
