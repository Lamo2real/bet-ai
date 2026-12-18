import { expect, test, type Page, type Request } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fakePool, type FakeUser } from '../src/auth/cognito/fakeCognito';
import { scan } from './support/axe';
import { WEB_ROOT, WEB_URL } from './support/env.mjs';

/**
 * Sign-in with NO real AWS. The page gets a fake /config.json that turns sign-in on. bet-ai's own
 * screens talk to a fake user pool API (cognito-idp, answered by page.route with the same SRP checks
 * a real pool does). Any other outside host fails the test, which proves no Amazon page is opened.
 * The real local API (STAGE=local) still serves /v1, so these tests prove what the browser sends.
 */

const IDP = 'https://cognito-idp.eu-north-1.amazonaws.com';
const HOSTED = 'https://fake-cognito.test';
const SHOTS = join(WEB_ROOT, 'e2e', '.artifacts', 'auth-screens');

interface Fake {
  pool: ReturnType<typeof fakePool>;
  apiAuth: { path: string; auth: string | null }[];
  outside: string[];
  hostedToken: URLSearchParams[];
}

const OWNER: FakeUser = { email: 'owner@example.test', password: 'Reading-desk-42!' };

/** Installs the fake config, the fake user pool and a guard against every other outside host. */
async function installFake(page: Page, users: FakeUser[] = [{ ...OWNER }]): Promise<Fake> {
  const pool = fakePool({ poolName: 'fake', users });
  const fake: Fake = { pool, apiAuth: [], outside: [], hostedToken: [] };

  // Registered first, so it only sees what no later route takes: anything outside the app fails.
  await page.route(
    (url) => url.hostname !== 'localhost' && url.hostname !== '127.0.0.1',
    (route) => {
      fake.outside.push(route.request().url());
      return route.abort('blockedbyclient');
    },
  );

  // The one outside read the app makes on its own: the desktop download button asks the GitHub API
  // which installers exist. It is not a sign-in page, so answer it as offline instead of failing.
  await page.route('https://api.github.com/**', (route) => route.abort('internetdisconnected'));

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
          hostedDomain: HOSTED,
          redirectPath: '/auth/callback',
        },
      }),
    }),
  );

  await page.route(`${IDP}/`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' } });
    }
    const res = await pool.fetch(req.url(), {
      method: 'POST',
      headers: { 'X-Amz-Target': req.headers()['x-amz-target'] ?? '' },
      body: req.postData() ?? '',
    });
    return route.fulfill({
      status: res.status,
      contentType: 'application/x-amz-json-1.1',
      headers: { 'access-control-allow-origin': '*' },
      body: await res.text(),
    });
  });

  // The old Hosted UI token endpoint, only for the callback test.
  await page.route(`${HOSTED}/oauth2/token`, (route) => {
    fake.hostedToken.push(new URLSearchParams(route.request().postData() ?? ''));
    return route.fulfill({
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({ access_token: 'hosted-access', refresh_token: 'hosted-refresh', expires_in: 3600 }),
    });
  });

  page.on('request', (req: Request) => {
    const url = new URL(req.url());
    if (url.origin === WEB_URL && url.pathname.startsWith('/v1/')) {
      fake.apiAuth.push({ path: url.pathname, auth: req.headers()['authorization'] ?? null });
    }
  });
  return fake;
}

const ops = (fake: Fake) => fake.pool.calls.map((c) => c.op);

async function signIn(page: Page, email: string, password: string) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function storedText(page: Page) {
  return page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
}

test.describe('In-app sign-in (fake user pool) @cross', () => {
  test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }));

  test('shows bet-ai sign-in first and sends no API call without a token', async ({ page }) => {
    const fake = await installFake(page);
    await page.setViewportSize({ width: 402, height: 874 });
    await page.goto('/');
    await expect(page.locator('h1')).toHaveText('The AI does the reading. You decide.');
    await expect(page.locator('h1')).toBeFocused();
    await expect(page.getByLabel('Email')).toHaveAttribute('autocomplete', 'username');
    await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('autocomplete', 'current-password');
    await expect(page.getByRole('button', { name: 'Forgot your password?' })).toBeVisible();
    await expect(page.getByRole('navigation')).toHaveCount(0);
    expect(fake.apiAuth).toEqual([]);
    expect(fake.outside).toEqual([]);
  });

  test('signs in with SRP, never opens an Amazon page, and sends a Bearer token on every /v1 call', async ({ page }) => {
    const fake = await installFake(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/picks');
    await signIn(page, OWNER.email, OWNER.password);
    await expect(page.locator('h1')).toHaveText('Picks');
    await expect(page).toHaveURL(/\/picks$/);
    // The card that held focus is gone: focus lands on the page, not on <body>.
    await expect.poll(() => page.evaluate(() => document.activeElement?.id ?? document.activeElement?.tagName)).toBe('main');
    expect(ops(fake)).toEqual(['InitiateAuth', 'RespondToAuthChallenge']);
    // SRP: the password itself never leaves the browser.
    for (const c of fake.pool.calls) expect(JSON.stringify(c.body)).not.toContain(OWNER.password);
    expect(fake.apiAuth.length).toBeGreaterThan(0);
    for (const call of fake.apiAuth) expect(call.auth, call.path).toBe(`Bearer access-${OWNER.email}`);
    const stored = await storedText(page);
    expect(stored).not.toContain('access-');
    expect(stored).not.toContain(OWNER.password);
    expect(stored).toContain(`"betai.auth.refresh":"refresh-${OWNER.email}"`);
    expect(fake.outside).toEqual([]);
  });

  test('a reload signs back in quietly with REFRESH_TOKEN_AUTH', async ({ page }) => {
    const fake = await installFake(page);
    await page.goto('/');
    await signIn(page, OWNER.email, OWNER.password);
    await expect(page.locator('h1')).toHaveText('Home');
    await page.reload();
    await expect(page.locator('h1')).toHaveText('Home');
    const refresh = fake.pool.calls.find((c) => c.body.AuthFlow === 'REFRESH_TOKEN_AUTH');
    expect(refresh?.body.AuthParameters).toEqual({ REFRESH_TOKEN: `refresh-${OWNER.email}` });
  });

  test('a wrong password shows one plain message, clears the password and focuses it', async ({ page }) => {
    await installFake(page);
    await page.goto('/');
    await signIn(page, OWNER.email, 'Not-the-password-1!');
    await expect(page.getByRole('alert')).toHaveText("That email and password don't match. Try again or reset your password.");
    await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
    await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
    // An email with no account reads exactly the same.
    await signIn(page, 'nobody@example.test', 'Not-the-password-1!');
    await expect(page.getByRole('alert')).toHaveText("That email and password don't match. Try again or reset your password.");
  });

  test('offline says so in plain words', async ({ page }) => {
    await installFake(page);
    await page.goto('/');
    await page.route(`${IDP}/`, (route) => route.abort('internetdisconnected'));
    await signIn(page, OWNER.email, OWNER.password);
    await expect(page.getByRole('alert')).toHaveText("You're offline. Connect to the internet and try again.");
  });

  test('first sign-in with a temporary password: choose your own, then into the app', async ({ page }) => {
    const fake = await installFake(page, [{ ...OWNER, password: 'Temp-pass-123456!', temporary: true }]);
    await page.setViewportSize({ width: 402, height: 874 });
    await page.goto('/');
    await signIn(page, OWNER.email, 'Temp-pass-123456!');
    await expect(page.locator('h1')).toHaveText('Choose your own password');
    await expect(page.locator('h1')).toBeFocused();
    await expect(page.getByLabel('New password', { exact: true })).toHaveAttribute('passwordrules', /minlength: 14/);
    await page.getByLabel('New password', { exact: true }).fill('Reading-desk-42!');
    await expect(page.locator('.auth-rules__row[data-met]')).toHaveCount(5);
    await page.getByLabel('Type it again').fill('Reading-desk-42!');
    await page.getByRole('button', { name: 'Save password' }).click();
    await expect(page.locator('h1')).toHaveText('Home');
    await expect(page.getByText('Your new password is saved')).toBeVisible();
    expect(fake.pool.calls.at(-1)!.body.ChallengeResponses).toEqual({ USERNAME: 'uid-owner', NEW_PASSWORD: 'Reading-desk-42!' });
    expect(await storedText(page)).not.toMatch(/Temp-pass|Reading-desk|sess-/);
  });

  test('welcome email link: email filled in, password focused, address cleaned, first sign-in works (1440x900, 402x874, 375x812)', async ({ page }) => {
    const fake = await installFake(page, [{ ...OWNER, password: 'Temp-pass-123456!', temporary: true }]);
    for (const [i, vp] of [{ width: 1440, height: 900 }, { width: 402, height: 874 }, { width: 375, height: 812 }].entries()) {
      await page.setViewportSize(vp);
      await page.goto(`/?email=${encodeURIComponent(OWNER.email.toUpperCase())}`);
      await expect(page.getByLabel('Email')).toHaveValue(OWNER.email);
      await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
      await expect(page.getByRole('status')).toContainText('Paste the temporary password from your email');
      await expect.poll(() => new URL(page.url()).search).toBe('');
      expect(await scan(page)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, `first-sign-in-link-${vp.width}x${vp.height}.png`) });
      if (i < 2) continue;
      // Typing or pasting the temporary password works; the link never carried it.
      await page.getByLabel('Password', { exact: true }).fill('Temp-pass-123456!');
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expect(page.locator('h1')).toHaveText('Choose your own password');
      await expect(page.getByText(/Choose a password that only you know/)).toBeVisible();
      expect(await scan(page)).toEqual([]);
      if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, `first-sign-in-new-password-${vp.width}x${vp.height}.png`) });
      await page.getByLabel('New password', { exact: true }).fill('Reading-desk-42!');
      await page.getByLabel('Type it again').fill('Reading-desk-42!');
      await page.getByRole('button', { name: 'Save password' }).click();
      await expect(page.locator('h1')).toHaveText('Home');
    }
    // (The Download button asks GitHub for the desktop release once signed in; that is not an Amazon page.)
    expect(fake.outside.filter((u) => !u.startsWith('https://api.github.com/'))).toEqual([]);
    // The password never appears in any address the page visited.
    expect(await page.evaluate(() => performance.getEntriesByType('navigation').map((e) => e.name).join(' '))).not.toContain('Temp-pass');
  });

  test('authenticator code (SOFTWARE_TOKEN_MFA)', async ({ page }) => {
    await installFake(page, [{ ...OWNER, totp: 'on' }]);
    await page.goto('/');
    await signIn(page, OWNER.email, OWNER.password);
    await expect(page.locator('h1')).toHaveText('Enter your sign-in code');
    await page.getByLabel('6-digit code').fill('999999');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText("That code isn't right. Codes change every 30 seconds, so use the newest one.")).toBeVisible();
    await page.getByLabel('6-digit code').fill('123456');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.locator('h1')).toHaveText('Home');
  });

  test('code app setup (MFA_SETUP)', async ({ page }) => {
    const fake = await installFake(page, [{ ...OWNER, totp: 'setup' }]);
    await page.goto('/');
    await signIn(page, OWNER.email, OWNER.password);
    await expect(page.locator('h1')).toHaveText('Add a sign-in code app');
    await expect(page.getByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP')).toBeVisible();
    await page.getByLabel('6-digit code').fill('123456');
    await page.getByRole('button', { name: 'Turn on codes' }).click();
    await expect(page.locator('h1')).toHaveText('Home');
    expect(ops(fake)).toEqual(['InitiateAuth', 'RespondToAuthChallenge', 'AssociateSoftwareToken', 'VerifySoftwareToken', 'RespondToAuthChallenge']);
  });

  test('forgot password: code by email, new password, then straight in', async ({ page }) => {
    const fake = await installFake(page, [{ ...OWNER, password: 'Old-password-123!' }]);
    await page.goto('/');
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByRole('button', { name: 'Forgot your password?' }).click();
    await expect(page.locator('h1')).toHaveText('Reset your password');
    await expect(page.getByLabel('Email')).toHaveValue(OWNER.email);
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.locator('h1')).toHaveText('Check your email');
    await page.getByLabel('Code', { exact: true }).fill('000000');
    await page.getByLabel('New password', { exact: true }).fill('New-password-123!');
    await page.getByLabel('Type it again').fill('New-password-123!');
    await page.getByRole('button', { name: 'Save new password' }).click();
    await expect(page.getByText('That code has expired. Send a new code.')).toBeVisible();
    await page.getByLabel('Code', { exact: true }).fill('654321');
    await page.getByRole('button', { name: 'Save new password' }).click();
    await expect(page.locator('h1')).toHaveText('Home');
    await expect(page.getByText('Password changed')).toBeVisible();
    expect(ops(fake)).toEqual(['ForgotPassword', 'ConfirmForgotPassword', 'ConfirmForgotPassword', 'InitiateAuth', 'RespondToAuthChallenge']);
  });

  test('sign out stays in the app, says so, and revokes the refresh token', async ({ page }) => {
    const fake = await installFake(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await signIn(page, OWNER.email, OWNER.password);
    await expect(page.locator('h1')).toHaveText('Home');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.locator('h1')).toHaveText('The AI does the reading. You decide.');
    await expect(page.getByRole('status')).toHaveText("You're signed out");
    await expect.poll(() => ops(fake).includes('RevokeToken')).toBe(true);
    expect(fake.pool.calls.find((c) => c.op === 'RevokeToken')!.body).toEqual({ ClientId: 'fake-client-id', Token: `refresh-${OWNER.email}` });
    expect(await page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('betai.auth')))).toEqual([]);
    expect(fake.outside).toEqual([]);
  });

  for (const [width, height] of [
    [402, 874],
    [375, 812],
    [320, 640],
  ] as const) {
    test(`sign out is pinned in the More sheet, visible without scrolling @ ${width}x${height}`, async ({ page }) => {
      await installFake(page);
      await page.setViewportSize({ width, height });
      await page.goto('/');
      await signIn(page, OWNER.email, OWNER.password);
      await expect(page.locator('h1')).toHaveText('Home');
      await page.getByRole('button', { name: 'More' }).click();
      const signOut = page.getByRole('dialog').getByRole('button', { name: /Sign out/ });
      await expect(signOut).toBeInViewport({ ratio: 1 });
      const box = (await signOut.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      await signOut.click();
      await expect(page.locator('h1')).toHaveText('The AI does the reading. You decide.');
    });
  }
});

test.describe('Old Hosted UI callback still works', () => {
  test('a callback with a matching state finishes the sign-in', async ({ page }) => {
    const fake = await installFake(page);
    await page.goto('/');
    await page.evaluate(() => {
      sessionStorage.setItem('betai.auth.verifier', 'v'.repeat(43));
      sessionStorage.setItem('betai.auth.state', 'state-1');
      sessionStorage.setItem('betai.auth.return', '/bets');
    });
    await page.goto('/auth/callback?code=c1&state=state-1');
    await expect(page.locator('h1')).toHaveText('My bets');
    expect(fake.hostedToken.map((b) => b.get('grant_type'))).toEqual(['authorization_code']);
  });

  test('signing out of a Hosted UI session also ends the Hosted UI cookie session, then comes back', async ({ page }) => {
    const fake = await installFake(page);
    const logouts: URL[] = [];
    await page.route(`${HOSTED}/logout**`, (route) => {
      const url = new URL(route.request().url());
      logouts.push(url);
      return route.fulfill({ status: 302, headers: { location: url.searchParams.get('logout_uri') ?? '/' } });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.evaluate(() => {
      sessionStorage.setItem('betai.auth.verifier', 'v'.repeat(43));
      sessionStorage.setItem('betai.auth.state', 'state-1');
      sessionStorage.setItem('betai.auth.return', '/');
    });
    await page.goto('/auth/callback?code=c1&state=state-1');
    await expect(page.locator('h1')).toHaveText('Home');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.locator('h1')).toHaveText('The AI does the reading. You decide.');
    expect(logouts).toHaveLength(1);
    expect(logouts[0]!.searchParams.get('client_id')).toBe('fake-client-id');
    expect(logouts[0]!.searchParams.get('logout_uri')).toBe(`${WEB_URL}/`);
    expect(await page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('betai.auth')))).toEqual([]);
    expect(fake.outside).toEqual([]);
  });

  test('a callback with the wrong state shows a plain error, and Try again opens bet-ai sign-in', async ({ page }) => {
    const fake = await installFake(page);
    await page.goto('/auth/callback?code=stolen&state=not-mine');
    await expect(page.locator('h1')).toHaveText('Sign in did not work');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('h1')).toHaveText('The AI does the reading. You decide.');
    expect(fake.hostedToken).toHaveLength(0);
  });
});

/** Makes the next InitiateAuth fail as offline (to reach "Password changed", which follows a failed auto sign-in). */
async function failNextSignIn(page: Page) {
  await page.route(`${IDP}/`, (route) =>
    (route.request().headers()['x-amz-target'] ?? '').endsWith('.InitiateAuth') ? route.abort('internetdisconnected') : route.fallback(),
  );
}

test.describe('Every sign-in step passes axe (WCAG 2.2 AA) on a phone', () => {
  test.use({ viewport: { width: 402, height: 874 } });

  test('sign in, its errors, choose a password, codes and code app setup', async ({ page }) => {
    await installFake(page, [{ ...OWNER, password: 'Temp-pass-123456!', temporary: true, totp: 'setup' }]);
    await page.goto('/');
    await expect(page.locator('h1')).toHaveText('The AI does the reading. You decide.');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText('Enter your email')).toBeVisible();
    expect(await scan(page), 'sign in, field errors').toEqual([]);
    await signIn(page, OWNER.email, 'Not-the-password-1!');
    await expect(page.getByRole('alert')).toContainText("don't match");
    await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('aria-invalid', 'true');
    expect(await scan(page), 'sign in, wrong password').toEqual([]);
    await page.getByLabel('Password', { exact: true }).fill('Temp-pass-123456!');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.locator('h1')).toHaveText('Choose your own password');
    expect(await scan(page), 'choose password').toEqual([]);
    await page.getByLabel('New password', { exact: true }).fill('short');
    await page.getByRole('button', { name: 'Save password' }).click();
    await expect(page.getByLabel('New password', { exact: true })).toHaveAttribute('aria-invalid', 'true');
    expect(await scan(page), 'choose password, errors').toEqual([]);
    await page.getByLabel('New password', { exact: true }).fill('Reading-desk-42!');
    await page.getByLabel('Type it again').fill('Reading-desk-42!');
    await page.getByRole('button', { name: 'Save password' }).click();
    await expect(page.locator('h1')).toHaveText('Add a sign-in code app');
    await expect(page.getByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP')).toBeVisible();
    expect(await scan(page), 'code app setup').toEqual([]);
    await page.getByLabel('6-digit code').fill('999999');
    await page.getByRole('button', { name: 'Turn on codes' }).click();
    await expect(page.getByText("That code isn't right.", { exact: false })).toBeVisible();
    expect(await scan(page), 'code app setup, wrong code').toEqual([]);
  });

  test('sign-in code, reset, check your email and password changed', async ({ page }) => {
    await installFake(page, [{ ...OWNER, totp: 'on' }]);
    await page.goto('/');
    await signIn(page, OWNER.email, OWNER.password);
    await expect(page.locator('h1')).toHaveText('Enter your sign-in code');
    expect(await scan(page), 'sign-in code').toEqual([]);
    await page.getByRole('button', { name: 'Back to sign in' }).click();
    await page.getByRole('button', { name: 'Forgot your password?' }).click();
    await expect(page.locator('h1')).toHaveText('Reset your password');
    expect(await scan(page), 'reset').toEqual([]);
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.locator('h1')).toHaveText('Check your email');
    expect(await scan(page), 'check your email').toEqual([]);
    await failNextSignIn(page);
    await page.getByLabel('Code', { exact: true }).fill('654321');
    await page.getByLabel('New password', { exact: true }).fill('New-password-123!');
    await page.getByLabel('Type it again').fill('New-password-123!');
    await page.getByRole('button', { name: 'Save new password' }).click();
    await expect(page.locator('h1')).toHaveText('Password changed');
    expect(await scan(page), 'password changed').toEqual([]);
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

test.describe('Sign-in layout on every phone and at large text', () => {
  const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

  const SIZES = [
    { width: 1440, height: 900 },
    { width: 768, height: 1024 },
    { width: 402, height: 874 },
    { width: 440, height: 956 },
    { width: 420, height: 912 },
    { width: 375, height: 812 },
    { width: 320, height: 640 },
    { width: 874, height: 402 },
  ];
  for (const { width, height } of SIZES) {
    for (const scale of ['100', '130']) {
      test(`fits with no sideways scroll: ${width}x${height} at ${scale} percent text`, async ({ page }) => {
        await installFake(page);
        await page.setViewportSize({ width, height });
        await page.goto('/');
        await page.evaluate((s) => document.documentElement.setAttribute('data-text-scale', s), scale);
        await expect(page.locator('h1')).toHaveText('The AI does the reading. You decide.');
        expect(await noSideways(page)).toBeLessThanOrEqual(0);
        const card = (await page.locator('.auth-card').boundingBox())!;
        for (const el of [page.getByRole('button', { name: 'Sign in' }), page.getByLabel('Email'), page.getByRole('button', { name: 'Show password' })]) {
          const box = (await el.boundingBox())!;
          expect(box.height).toBeGreaterThanOrEqual(44);
          expect(box.x).toBeGreaterThanOrEqual(card.x);
          expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width + 0.5);
        }
        // Fields use at least 16 px text, so iOS never zooms in on focus.
        expect(parseFloat(await page.getByLabel('Email').evaluate((el) => getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
        if (width === 402 && scale === '100') await page.screenshot({ path: join(SHOTS, `sign-in-${width}.png`), fullPage: true });
      });
    }
  }

  test('200 percent zoom (640 x 400 CSS px) still works: the card scrolls and nothing is cut off', async ({ page }) => {
    await installFake(page);
    await page.setViewportSize({ width: 640, height: 400 });
    await page.goto('/');
    expect(await noSideways(page)).toBeLessThanOrEqual(0);
    await page.getByRole('button', { name: 'Forgot your password?' }).scrollIntoViewIfNeeded();
    await expect(page.getByRole('button', { name: 'Forgot your password?' })).toBeInViewport();
  });

  test('the stroke is decorative and does not move under reduced motion', async ({ page }) => {
    await installFake(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(page.locator('.auth-mark__stroke')).toHaveAttribute('aria-hidden', 'true');
    const state = await page.locator('.auth-mark__main').evaluate((el) => ({
      animation: getComputedStyle(el).animationName,
      offset: getComputedStyle(el).strokeDashoffset,
      running: el.getAnimations().length,
    }));
    expect(state.animation).toBe('none');
    expect(state.running).toBe(0);
    expect(parseFloat(state.offset)).toBe(0);
  });

  test('the headline is set in the serif and everything else in Geist', async ({ page }) => {
    await installFake(page);
    await page.goto('/');
    await page.evaluate(() => document.fonts.ready);
    expect(await page.locator('h1').evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^"?Instrument Serif/);
    for (const el of [page.getByRole('button', { name: 'Sign in' }), page.getByLabel('Email'), page.getByText('Email', { exact: true })]) {
      expect(await el.evaluate((e) => getComputedStyle(e).fontFamily)).toMatch(/^"?Geist Variable/);
    }
  });
});

/**
 * The sign-in's own look: every step as a picture at desktop, iPhone 17 and the small phone, saved to
 * e2e/.artifacts/auth-screens (git-ignored) for review. It also checks the brand side never leaves.
 */
test.describe('Every sign-in step in its own style (pictures)', () => {
  test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }));
  const SHOT_SIZES = [
    { width: 1440, height: 900, name: 'desktop-1440' },
    { width: 402, height: 874, name: 'iphone17-402' },
    { width: 375, height: 812, name: 'phone-375' },
  ];
  for (const { width, height, name } of SHOT_SIZES) {
    test(`every step @ ${name}`, async ({ page }) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width, height });
      const shot = async (step: string) => {
        await expect(page.locator('.auth-brand')).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), step).toBeLessThanOrEqual(0);
        // Let a step change finish (view transition plus the content rise) before the picture.
        await page.waitForTimeout(500);
        await page.screenshot({ path: join(SHOTS, `${name}-${step}.png`) });
      };
      await installFake(page, [{ ...OWNER, password: 'Temp-pass-123456!', temporary: true, totp: 'setup' }]);
      await page.goto('/');
      await expect(page.locator('h1')).toHaveText('The AI does the reading. You decide.');
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(600);
      await shot('01-sign-in');
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expect(page.getByText('Enter your email')).toBeVisible();
      await shot('02-field-errors');
      await signIn(page, OWNER.email, 'Not-the-password-1!');
      await expect(page.getByRole('alert')).toContainText("don't match");
      await shot('03-wrong-password');
      await page.getByLabel('Password', { exact: true }).fill('Temp-pass-123456!');
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expect(page.locator('h1')).toHaveText('Choose your own password');
      await page.getByLabel('New password', { exact: true }).fill('Reading-desk');
      await page.locator('h1').focus();
      await shot('04-new-password');
      await page.getByLabel('New password', { exact: true }).fill('Reading-desk-42!');
      await page.getByLabel('Type it again').fill('Reading-desk-42!');
      await page.getByRole('button', { name: 'Save password' }).click();
      await expect(page.getByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP')).toBeVisible();
      await shot('05-code-app-setup');
    });

    test(`code, reset, check your email, changed, loading and error @ ${name}`, async ({ page }) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width, height });
      const shot = async (step: string) => {
        await expect(page.locator('.auth-brand')).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), step).toBeLessThanOrEqual(0);
        await page.waitForTimeout(500);
        await page.screenshot({ path: join(SHOTS, `${name}-${step}.png`) });
      };
      await installFake(page, [{ ...OWNER, totp: 'on' }]);
      await page.goto('/');
      await signIn(page, OWNER.email, OWNER.password);
      await expect(page.locator('h1')).toHaveText('Enter your sign-in code');
      await shot('06-sign-in-code');
      await page.getByRole('button', { name: 'Back to sign in' }).click();
      await page.getByRole('button', { name: 'Forgot your password?' }).click();
      await expect(page.locator('h1')).toHaveText('Reset your password');
      await shot('07-forgot-password');
      await page.getByRole('button', { name: 'Send code' }).click();
      await expect(page.locator('h1')).toHaveText('Check your email');
      await shot('08-check-your-email');
      await failNextSignIn(page);
      await page.getByLabel('Code', { exact: true }).fill('654321');
      await page.getByLabel('New password', { exact: true }).fill('New-password-123!');
      await page.getByLabel('Type it again').fill('New-password-123!');
      await page.getByRole('button', { name: 'Save new password' }).click();
      await expect(page.locator('h1')).toHaveText('Password changed');
      await shot('09-password-changed');
      await page.goto('/auth/callback?code=stolen&state=not-mine');
      await expect(page.locator('h1')).toHaveText('Sign in did not work');
      await shot('11-error');
    });
  }

  test('loading: a reload holds on "Signing you in" in the same style', async ({ page }) => {
    await page.setViewportSize({ width: 402, height: 874 });
    await installFake(page);
    await page.goto('/');
    await signIn(page, OWNER.email, OWNER.password);
    await expect(page.locator('h1')).toHaveText('Home');
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    await page.route(`${IDP}/`, async (route) => {
      if ((route.request().postData() ?? '').includes('REFRESH_TOKEN_AUTH')) await held;
      return route.fallback();
    });
    await page.reload();
    await expect(page.locator('h1')).toHaveText('Signing you in');
    await expect(page.locator('.auth-brand')).toBeVisible();
    await page.waitForTimeout(900);
    for (const { width, height, name } of SHOT_SIZES) {
      await page.setViewportSize({ width, height });
      await page.screenshot({ path: join(SHOTS, `${name}-10-loading.png`) });
    }
    release();
    await expect(page.locator('h1')).toHaveText('Home');
  });

  test('the brand side builds in once, then only the reading drifts slowly', async ({ page }) => {
    await installFake(page, [{ ...OWNER, totp: 'on' }]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(page.locator('.auth-stage')).toHaveAttribute('data-intro', 'true');
    // Every part of the build ends within one second. The only loop is the reading's slow drift.
    const timings = await page.locator('.auth-scene').evaluate((el) =>
      el.getAnimations({ subtree: true }).map((a) => ({ name: (a as CSSAnimation).animationName, end: Number(a.effect?.getComputedTiming().endTime ?? 0) })),
    );
    expect(Math.max(0, ...timings.filter((t) => t.name !== 'auth-drift').map((t) => t.end))).toBeLessThan(1000);
    expect(timings.filter((t) => t.end === Infinity).map((t) => t.name)).toEqual(['auth-drift']);
    await page.getByRole('button', { name: 'Forgot your password?' }).click();
    await expect(page.locator('h1')).toHaveText('Reset your password');
    await expect(page.locator('.auth-stage')).not.toHaveAttribute('data-intro', 'true');
    // Later steps do not build again: only the drift runs.
    expect(await page.locator('.auth-scene').evaluate((el) => el.getAnimations({ subtree: true }).map((a) => (a as CSSAnimation).animationName))).toEqual(['auth-drift']);
    // The headline is a still copy on later steps, hidden from screen readers.
    await expect(page.locator('.auth-brand__title')).toHaveAttribute('aria-hidden', 'true');
  });

  test('the picture does not move under reduced motion', async ({ page }) => {
    await installFake(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(page.locator('h1')).toBeFocused();
    expect(await page.locator('.auth-scene').evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
  });
});

test.describe('On a touch phone the brand band folds while typing', () => {
  test.use({ viewport: { width: 402, height: 874 }, hasTouch: true, isMobile: true });

  /** The fold runs over --dur-base and a new step slides in: wait until nothing but the slow drift loop
   * is running, as a person would before the next tap. */
  async function settled(page: Page) {
    await page.waitForFunction(() =>
      !document.getAnimations().some((a) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity),
    );
  }

  test('focus in a field folds the band, the headline stays the h1, nothing scrolls sideways', async ({ page }) => {
    await installFake(page);
    await page.goto('/');
    await expect(page.locator('h1')).toBeFocused();
    const open = (await page.locator('.auth-brand').boundingBox())!.height;
    await page.getByLabel('Email').focus();
    await settled(page);
    const folded = (await page.locator('.auth-brand').boundingBox())!.height;
    expect(folded).toBeLessThan(open / 2);
    await expect(page.locator('h1')).toHaveText('The AI does the reading. You decide.');
    await expect(page.locator('h1')).toBeVisible();
    // The fields and the button sit in the top half, above where the keyboard opens.
    const button = (await page.getByRole('button', { name: 'Sign in' }).boundingBox())!;
    expect(button.y + button.height).toBeLessThan(874 / 2 + 60);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    mkdirSync(SHOTS, { recursive: true });
    await page.waitForTimeout(900);
    await page.screenshot({ path: join(SHOTS, 'iphone17-402-12-keyboard-open.png') });
  });

  /** A finger tap on the middle of the control, where it is when the finger goes down. */
  async function tap(page: Page, name: string) {
    const box = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  }

  test('a tap on a button with a field focused lands: the band stays folded when the field lets go', async ({ page }) => {
    await installFake(page);
    await page.goto('/');
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByLabel('Password', { exact: true }).fill(OWNER.password);
    await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
    await settled(page);
    const folded = (await page.locator('.auth-brand').boundingBox())!.height;

    // Show password: the field shows its text, and nothing moved.
    const before = (await page.getByRole('button', { name: 'Sign in', exact: true }).boundingBox())!.y;
    await tap(page, 'Show password');
    await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'text');
    expect((await page.locator('.auth-brand').boundingBox())!.height).toBe(folded);
    expect((await page.getByRole('button', { name: 'Sign in', exact: true }).boundingBox())!.y).toBe(before);

    // Back in the field, then a tap on Sign in signs in.
    await page.getByLabel('Password', { exact: true }).focus();
    await tap(page, 'Sign in');
    await expect(page.locator('h1')).toHaveText('Home');
  });

  test('taps on Forgot your password?, Send code and Save new password land with a field focused', async ({ page }) => {
    await installFake(page, [{ ...OWNER, password: 'Old-password-123!' }]);
    await page.goto('/');
    await page.getByLabel('Email').fill(OWNER.email);
    await expect(page.getByLabel('Email')).toBeFocused();
    await settled(page);
    await tap(page, 'Forgot your password?');
    await expect(page.locator('h1')).toHaveText('Reset your password');

    await page.getByLabel('Email').focus();
    await settled(page);
    await tap(page, 'Send code');
    await expect(page.locator('h1')).toHaveText('Check your email');

    await page.getByLabel('Code', { exact: true }).fill('654321');
    await page.getByLabel('New password', { exact: true }).fill('New-password-123!');
    await page.getByLabel('Type it again').fill('New-password-123!');
    await expect(page.getByLabel('Type it again')).toBeFocused();
    await settled(page);
    await tap(page, 'Save new password');
    await expect(page.locator('h1')).toHaveText('Home');
  });
});
