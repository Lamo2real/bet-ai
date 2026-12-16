import { expect, test, type Page, type Request } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { WEB_ROOT, WEB_URL } from './support/env.mjs';

/**
 * Cognito sign-in with NO real AWS. The page gets a fake /config.json that turns sign-in on, and a
 * fake Cognito (authorize, token and logout addresses) answered by page.route. The real local API
 * (STAGE=local) still serves /v1, so these tests only prove what the browser sends.
 */

const COGNITO = 'https://fake-cognito.test';
const CALLBACK = `${WEB_URL}/auth/callback`;
const SHOTS = join(WEB_ROOT, 'e2e', '.artifacts', 'auth-screens');

const b64url = (buf: Buffer) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

interface Fake {
  authorizeUrls: URL[];
  tokenBodies: URLSearchParams[];
  apiAuth: { path: string; auth: string | null }[];
  logoutUrls: URL[];
}

/** Installs the fake config and the fake Cognito. */
async function installFakeCognito(page: Page): Promise<Fake> {
  const fake: Fake = { authorizeUrls: [], tokenBodies: [], apiAuth: [], logoutUrls: [] };

  await page.route('**/config.json', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        stage: 'test',
        auth: {
          mode: 'cognito',
          region: 'eu-north-1',
          userPoolId: 'eu-north-1_fake',
          clientId: 'fake-client-id',
          hostedDomain: COGNITO,
          redirectPath: '/auth/callback',
        },
      }),
    }),
  );

  // Cognito's sign-in page, played by a redirect straight back with a one-time code.
  await page.route(`${COGNITO}/oauth2/authorize*`, (route) => {
    const url = new URL(route.request().url());
    fake.authorizeUrls.push(url);
    const back = new URL(CALLBACK);
    back.searchParams.set('code', 'fake-code');
    back.searchParams.set('state', url.searchParams.get('state') ?? '');
    return route.fulfill({ status: 302, headers: { location: back.toString() } });
  });

  await page.route(`${COGNITO}/oauth2/token`, (route) => {
    const body = new URLSearchParams(route.request().postData() ?? '');
    fake.tokenBodies.push(body);
    const grant = body.get('grant_type');
    // The server side of PKCE: the verifier must hash to the challenge sent earlier.
    const challenge = b64url(createHash('sha256').update(body.get('code_verifier') ?? '').digest());
    const ok = grant === 'refresh_token' || challenge === fake.authorizeUrls.at(-1)?.searchParams.get('code_challenge');
    if (!ok) return route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"invalid_grant"}' });
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        access_token: 'fake-access-token',
        id_token: 'fake-id-token',
        refresh_token: 'fake-refresh-token',
        expires_in: 3600,
        token_type: 'Bearer',
      }),
    });
  });

  await page.route(`${COGNITO}/logout*`, (route) => {
    const url = new URL(route.request().url());
    fake.logoutUrls.push(url);
    return route.fulfill({ status: 302, headers: { location: url.searchParams.get('logout_uri') ?? WEB_URL } });
  });

  page.on('request', (req: Request) => {
    const url = new URL(req.url());
    if (url.origin === WEB_URL && url.pathname.startsWith('/v1/')) {
      fake.apiAuth.push({ path: url.pathname, auth: req.headers()['authorization'] ?? null });
    }
  });
  return fake;
}

test.describe('Cognito sign-in (fake Cognito)', () => {
  test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }));

  test('shows the sign-in screen first and sends no API call without a token', async ({ page }) => {
    const fake = await installFakeCognito(page);
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto('/');
    await expect(page.locator('h1')).toHaveText('The AI does the reading. You decide.');
    await expect(page.locator('h1')).toBeFocused();
    await expect(page.getByText('It looks at every match and shows you its reasons')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await page.screenshot({ path: join(SHOTS, 'sign-in-375.png') });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: join(SHOTS, 'sign-in-1440.png') });
    expect(fake.apiAuth).toEqual([]);
  });

  test('redirects with PKCE, then loads the app with a Bearer token on every /v1 call', async ({ page }) => {
    const fake = await installFakeCognito(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/picks');
    await page.getByRole('button', { name: 'Sign in' }).click();

    // The app comes back with the app screen, on the page the person first asked for.
    await expect(page).toHaveURL(/\/picks$/);
    await expect(page.locator('h1')).toHaveText('Picks');

    expect(fake.authorizeUrls).toHaveLength(1);
    const q = fake.authorizeUrls[0]!.searchParams;
    expect(fake.authorizeUrls[0]!.pathname).toBe('/oauth2/authorize');
    expect(q.get('response_type')).toBe('code');
    expect(q.get('client_id')).toBe('fake-client-id');
    expect(q.get('redirect_uri')).toBe(CALLBACK);
    expect(q.get('scope')).toBe('openid email profile');
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.get('state')).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect(q.get('client_secret')).toBeNull();

    // Code exchange: public client, verifier sent, no secret.
    expect(fake.tokenBodies).toHaveLength(1);
    const body = fake.tokenBodies[0]!;
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code')).toBe('fake-code');
    expect(body.get('client_secret')).toBeNull();
    expect(body.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43,128}$/);

    // Every /v1 call after sign-in carries the access token.
    expect(fake.apiAuth.length).toBeGreaterThan(0);
    for (const call of fake.apiAuth) expect(call.auth, call.path).toBe('Bearer fake-access-token');

    // Storage: only the refresh token, only in sessionStorage. The access token is memory only.
    const stored = await page.evaluate(() => ({
      local: JSON.stringify({ ...localStorage }),
      session: { ...sessionStorage },
    }));
    expect(stored.local).not.toContain('fake-');
    expect(stored.session['betai.auth.refresh']).toBe('fake-refresh-token');
    expect(JSON.stringify(stored.session)).not.toContain('fake-access-token');
    expect(stored.session['betai.auth.verifier']).toBeUndefined();
    expect(stored.session['betai.auth.state']).toBeUndefined();
  });

  test('a reload signs back in quietly with the refresh token', async ({ page }) => {
    const fake = await installFakeCognito(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.locator('h1')).toHaveText('Home');
    await page.reload();
    await expect(page.locator('h1')).toHaveText('Home');
    expect(fake.tokenBodies.map((b) => b.get('grant_type'))).toEqual(['authorization_code', 'refresh_token']);
  });

  test('a callback with the wrong state shows a plain error and does not sign in', async ({ page }) => {
    const fake = await installFakeCognito(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.locator('h1')).toHaveText('Home');
    await page.evaluate(() => sessionStorage.clear());
    await page.goto('/auth/callback?code=stolen&state=not-mine');
    await expect(page.locator('h1')).toHaveText('Sign in did not work');
    await expect(page.getByText('We could not sign you in. Please try again.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    expect(fake.tokenBodies).toHaveLength(1);
  });

  test('sign out clears everything and goes through the Cognito logout address', async ({ page }) => {
    const fake = await installFakeCognito(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.locator('h1')).toHaveText('Home');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.locator('h1')).toHaveText('The AI does the reading. You decide.');
    expect(fake.logoutUrls).toHaveLength(1);
    expect(fake.logoutUrls[0]!.searchParams.get('client_id')).toBe('fake-client-id');
    expect(fake.logoutUrls[0]!.searchParams.get('logout_uri')).toBe(`${WEB_URL}/`);
    expect(await page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('betai.auth')))).toEqual([]);
  });

  test('sign out is in the More sheet on a phone', async ({ page }) => {
    await installFakeCognito(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.locator('h1')).toHaveText('Home');
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /Sign out/ }).click();
    await expect(page.locator('h1')).toHaveText('The AI does the reading. You decide.');
  });
});

test.describe('Local development (no config.json)', () => {
  test('opens the app with no sign-in and no Authorization header', async ({ page }) => {
    const auth: (string | null)[] = [];
    page.on('request', (req) => {
      if (new URL(req.url()).pathname.startsWith('/v1/')) auth.push(req.headers()['authorization'] ?? null);
    });
    await page.goto('/');
    await expect(page.locator('h1')).toHaveText('Home');
    await expect(page.getByText('The AI does the reading. You decide.')).toHaveCount(0);
    expect(auth.length).toBeGreaterThan(0);
    expect(auth.every((a) => a === null)).toBe(true);
    await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  });
});

test.describe('Sign-in screen layout and the stroke under "decide"', () => {
  const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

  for (const { name, width, height, scale } of [
    { name: '375 px phone', width: 375, height: 812, scale: '100' },
    { name: '375 px phone at 130 percent text', width: 375, height: 812, scale: '130' },
    { name: '320 px reflow at 130 percent text', width: 320, height: 640, scale: '130' },
  ]) {
    test(`fits with no sideways scroll: ${name}`, async ({ page }) => {
      await installFakeCognito(page);
      await page.setViewportSize({ width, height });
      await page.goto('/');
      // The same attribute the Text size setting writes.
      await page.evaluate((s) => document.documentElement.setAttribute('data-text-scale', s), scale);
      await expect(page.locator('h1')).toHaveText('The AI does the reading. You decide.');
      expect(await noSideways(page)).toBeLessThanOrEqual(0);
      const button = page.getByRole('button', { name: 'Sign in' });
      const box = (await button.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      const card = (await page.locator('.auth-card').boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width);
    });
  }

  test('the stroke is decorative and does not move under reduced motion', async ({ page }) => {
    await installFakeCognito(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    const stroke = page.locator('.auth-mark__stroke');
    await expect(stroke).toHaveAttribute('aria-hidden', 'true');
    const state = await page.locator('.auth-mark__main').evaluate((el) => ({
      animation: getComputedStyle(el).animationName,
      offset: getComputedStyle(el).strokeDashoffset,
      running: el.getAnimations().length,
    }));
    expect(state.animation).toBe('none');
    expect(state.running).toBe(0);
    expect(parseFloat(state.offset)).toBe(0);
  });

  test('the headline is set in the serif and the button in Geist', async ({ page }) => {
    await installFakeCognito(page);
    await page.goto('/');
    await page.evaluate(() => document.fonts.ready);
    expect(await page.locator('h1').evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^"?Instrument Serif/);
    expect(await page.getByRole('button', { name: 'Sign in' }).evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^"?Geist Variable/);
  });
});
