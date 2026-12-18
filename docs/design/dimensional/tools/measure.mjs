// Measures the rendered bet-ai web UI for the dimensional drawings.
// Usage (from the repo root, with the API and web dev server running):
//   node docs/design/dimensional/tools/measure.mjs http://localhost:5173 > docs/design/dimensional/measurements.json
// Read only: it opens the ACCEPT BET sheet and closes it again, and it never confirms a bet.
// The "update" screen needs the dev server started with VITE_UPDATE_CHECK=on (the new-version pop-up is
// off in development otherwise); it answers /version.json with a newer build id through page.route.
// ONLY=update,picks measures only those screens (merge the result into measurements.json by key).
import { chromium } from 'playwright';

const BASE = process.argv[2] ?? 'http://localhost:5173';
const VIEWPORTS = { phone: [390, 844], tablet: [834, 1112], desktop: [1440, 900] };

const SCREENS = [
  { key: 'overview', path: '/', detail: '.ov-facts-panel, .ov-picks-panel' },
  { key: 'picks', path: '/picks', detail: 'article.rec-card' },
  // parts: elements too deep for the detail walk, measured with their descendants (the safer gambling note).
  { key: 'accept', path: '/picks', action: 'accept', detail: '.accept-sheet', parts: ['.accept-sheet .rg-note'] },
  { key: 'decline', path: '/picks', action: 'decline', detail: 'article[aria-label^="Skipped"]' },
  { key: 'bets', path: '/bets', detail: '.bet-card, .tabs__panel .lg' },
  { key: 'accounts', path: '/accounts', detail: '.acct-tiles > *, .acct-grid > *' },
  { key: 'performance', path: '/performance', detail: '.perf-rows-panel, .perf-table-panel' },
  // The evidence card per strategy (progress bar, verdict, CLV, ROI and log loss) and the edge panel.
  { key: 'performance-evidence', path: '/performance', detail: '.perf-evidence' },
  { key: 'performance-edge', path: '/performance', detail: '.perf-edge' },
  { key: 'live', path: '/live', detail: '.live-card' },
  { key: 'health', path: '/health', detail: 'main .lg--panel' },
  { key: 'help', path: '/help', detail: '.help-steps > li > *' },
  { key: 'settings', path: '/settings', detail: 'main nav.lg--panel' },
  { key: 'settings-leaf', path: '/settings/money/stop', detail: '.st-tree' },
  { key: 'update', path: '/', action: 'update', detail: '.update-prompt' },
  // The same pop-up while a DON'T BET can still be undone: one line, away from the skipped row.
  // The command palette (Cmd or Ctrl+K) over Home: the top bar trigger on tablet and desktop, More on phones.
  { key: 'palette', path: '/', action: 'palette', detail: '.palette' },
  // The sign-in screen: a faked /config.json turns sign-in on (fake domain, as e2e/auth.spec.ts does).
  // Nothing is clicked, so no sign-in starts and no address outside this machine is opened.
  // detail: the form side; parts: the brand side (side by side from 960, a top band on phones).
  { key: 'auth', path: '/', action: 'auth', detail: '.auth-card', parts: ['.auth-brand'] },
  // People (the administrator's pages), measured with made-up people answered through page.route, so nothing is written.
  { key: 'people', path: '/admin', action: 'people', detail: '.adm-panel' },
  { key: 'person', path: '/admin/u-nina', action: 'people', detail: '.adm-summary, .adm-actions' },
];
// Fictional people for the People screens (no real names, DEMO only).
const FAKE_PEOPLE = {
  identity: [
    { sub: 'admin-sub-0001', email: 'owner@example.test', name: 'Olive Owner', enabled: true, status: 'CONFIRMED', createdAtUtc: '2026-12-01T09:00:00Z', isAdmin: true },
    { sub: 'nina-sub-0001', email: 'nina@example.test', name: 'Nina Example', enabled: true, status: 'FORCE_CHANGE_PASSWORD', createdAtUtc: '2026-12-16T09:00:00Z', isAdmin: false },
    { sub: 'alex-sub-0001', email: 'alex@example.test', name: 'Alex Example', enabled: true, status: 'CONFIRMED', createdAtUtc: '2026-12-10T09:00:00Z', isAdmin: false },
    { sub: 'olga-sub-0001', email: 'olga@example.test', name: 'Olga Example', enabled: false, status: 'CONFIRMED', createdAtUtc: '2026-12-05T09:00:00Z', isAdmin: false },
  ],
  users: [
    ['u-admin', 'admin-sub-0001', 'Olive Owner', 'owner@example.test', 'ADMIN', 'ACTIVE', '2026-12-17T08:00:00Z'],
    ['u-nina', 'nina-sub-0001', 'Nina Example', 'nina@example.test', 'USER', 'ACTIVE', null],
    ['u-alex', 'alex-sub-0001', 'Alex Example', 'alex@example.test', 'USER', 'ACTIVE', '2026-12-16T18:00:00Z'],
    ['u-olga', 'olga-sub-0001', 'Olga Example', 'olga@example.test', 'USER', 'DISABLED', '2026-12-08T18:00:00Z'],
  ].map(([id, signInId, displayName, email, role, status, lastSeenAtUtc]) => ({ id, signInId, displayName, email, role, status, createdAtUtc: '2026-12-01T09:00:00Z', lastSeenAtUtc, picksWaiting: 0, bets: 0, accounts: 1 })),
};
const FAKE_AUTH_CONFIG = {
  stage: 'test',
  auth: { mode: 'cognito', region: 'eu-north-1', userPoolId: 'eu-north-1_fake', clientId: 'fake-client-id', hostedDomain: 'https://fake-cognito.test', redirectPath: '/auth/callback' },
};
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null;

function collect([scopeSel, detailSel, partSels]) {
  const px = (v) => (v === 'normal' || v === 'auto' || v === '' ? v : Math.round(parseFloat(v) * 100) / 100);
  const name = (el) => {
    const cls = [...el.classList].filter((c) => !c.startsWith('is-')).slice(0, 2).join('.');
    return el.tagName.toLowerCase() + (cls ? '.' + cls : '');
  };
  const info = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return {
      name: name(el),
      text: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40),
      x: Math.round(r.x), y: Math.round(r.y + scrollY), w: Math.round(r.width), h: Math.round(r.height),
      pad: [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft].map(px),
      gap: [px(s.rowGap), px(s.columnGap)],
      radius: px(s.borderTopLeftRadius),
      border: px(s.borderTopWidth),
      font: px(s.fontSize), weight: s.fontWeight, lh: px(s.lineHeight),
      minH: px(s.minHeight), display: s.display, gtc: s.gridTemplateColumns,
    };
  };
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const all = (sel, root = document) => [...root.querySelectorAll(sel)].filter(vis).map(info);
  const scope = document.querySelector(scopeSel) ?? document.querySelector('main');
  const nav = document.querySelector('nav.bottom-nav, nav.nav-rail, nav.sidebar');
  // Structure: the page root and its children two levels down.
  const root = scope.firstElementChild ?? scope;
  const blocks = [];
  const walk = (el, depth) => {
    if (!vis(el)) return;
    blocks.push({ depth, ...info(el) });
    if (depth < 4) [...el.children].forEach((c) => walk(c, depth + 1));
  };
  walk(root, 0);
  const interactive = all('button, a[href], input, select, textarea, [role="switch"], summary', scope)
    .concat(nav ? all('a, button', nav) : []);
  let detail = null;
  const dEl = detailSel ? [...document.querySelectorAll(detailSel)].find(vis) : null;
  if (dEl) {
    const kids = [];
    const walkD = (el, depth) => {
      [...el.children].forEach((c) => {
        if (!vis(c)) return;
        const i = info(c);
        if (i.w >= 8 && i.h >= 8) kids.push({ depth, ...i });
        if (depth < 2) walkD(c, depth + 1);
      });
    };
    walkD(dEl, 1);
    detail = { ...info(dEl), kids };
  }
  const parts = {};
  for (const sel of partSels ?? []) {
    const el = [...document.querySelectorAll(sel)].find(vis);
    parts[sel] = el ? { ...info(el), kids: [...el.querySelectorAll('*')].filter(vis).map((k) => ({ depth: k.parentElement === el ? 1 : 2, ...info(k) })) } : null;
  }
  return {
    detail,
    parts,
    viewport: [innerWidth, innerHeight],
    doc: [document.scrollingElement.scrollWidth, document.scrollingElement.scrollHeight],
    nav: nav ? info(nav) : null,
    navItems: nav ? all('a, button', nav) : [],
    topbar: document.querySelector('.topbar') ? info(document.querySelector('.topbar')) : null,
    download: document.querySelector('.dl-app') ? info(document.querySelector('.dl-app')) : null,
    topbarStatus: document.querySelector('.topbar__status') ? info(document.querySelector('.topbar__status')) : null,
    h1: document.querySelector('h1') ? info(document.querySelector('h1')) : null,
    column: document.querySelector('.shell__column') ? info(document.querySelector('.shell__column')) : null,
    main: info(document.querySelector('main')),
    scope: info(scope),
    blocks,
    panels: all('.lg, .f-panel', scope),
    headings: all('h2, h3', scope),
    buttons: all('.btn, .icon-button, .chip', scope),
    smallTargets: interactive.filter((t) => t.w < 24 || t.h < 24),
    under44: interactive.filter((t) => (t.w < 44 || t.h < 44) && /btn|nav|item/.test(t.name)),
  };
}

const browser = await chromium.launch();
const out = { measuredAt: new Date().toISOString(), base: BASE, screens: {} };
for (const s of SCREENS) {
  if (ONLY && !ONLY.has(s.key)) continue;
  out.screens[s.key] = {};
  for (const [vp, [w, h]] of Object.entries(VIEWPORTS)) {
    // A fixed Mac browser, so the top bar Download button (shown in a browser tab on a computer) is
    // measured the same on every machine.
    const page = await browser.newPage({ viewport: { width: w, height: h }, userAgent: MAC_UA });
    // GitHub is never asked: the release list is "not reachable", so the Download button shows with its
    // fixed link, the same on every run.
    await page.route('https://api.github.com/**', (route) => route.abort('internetdisconnected'));
    if (s.action === 'auth') {
      await page.route('**/config.json', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(FAKE_AUTH_CONFIG) }));
      await page.route('https://fake-cognito.test/**', (route) => route.abort());
    }
    if (s.action === 'people') {
      const reply = (route, body) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
      await page.route('**/v1/me', (route) => reply(route, { id: 'u-admin', displayName: 'Olive Owner', email: null, authMode: 'dev', role: 'ADMIN' }));
      await page.route('**/v1/admin/identity/users', (route) => reply(route, { users: FAKE_PEOPLE.identity }));
      await page.route('**/v1/admin/users', (route) => reply(route, { users: FAKE_PEOPLE.users }));
      await page.route(/\/v1\/admin\/users\/u-nina\/settings/, (route) => reply(route, { money: { globalStop: false } }));
      await page.route(/\/v1\/admin\/users\/u-nina\/(bets|picks|accounts|notifications)/, (route) => reply(route, { bets: [], recommendations: [], accounts: [], notifications: [] }));
    }
    await page.goto(BASE + s.path);
    await page.locator('h1').first().waitFor();
    await page.waitForFunction(() => !document.querySelector('main [aria-busy="true"], main .skeleton'), null, { timeout: 20000 }).catch(() => {});
    await page.evaluate(() => document.fonts.ready);
    let scope = 'main';
    // The sign-in picture builds in once (under 1 s): measure it at rest. allSettled, because a cancelled
    // animation rejects its finished promise. The reading's slow drift loop is held at its start (full height).
    if (s.action === 'auth') {
      await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished)));
      await page.evaluate(() => document.getAnimations().filter((a) => a.animationName === 'auth-drift').forEach((a) => { a.pause(); a.currentTime = 0; }));
    }
    if (s.action === 'accept') {
      await page.locator('article.rec-card[data-status="AWAITING_USER"]').first().getByRole('button', { name: /accept bet/i }).click();
      await page.locator('.accept-sheet').waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(500);
      scope = '.accept-sheet';
    }
    if (s.action === 'decline') {
      await page.locator('article.rec-card[data-status="AWAITING_USER"]').first().getByRole('button', { name: /don.?t bet/i }).click();
      await page.getByRole('button', { name: 'Undo' }).first().waitFor();
      scope = 'article[aria-label^="Skipped"]';
    }
    if (s.action === 'palette') {
      if (vp === 'phone') {
        await page.getByRole('button', { name: 'More' }).click();
        await page.getByRole('dialog', { name: 'More' }).getByRole('button', { name: /Search/ }).click();
      } else {
        await page.getByRole('banner').getByRole('button', { name: 'Search' }).click();
      }
      await page.locator('.palette[data-state="open"]').waitFor();
      await page.waitForTimeout(300);
      scope = '.palette';
    }
    if (s.action === 'update') {
      await page.route('**/version.json*', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ buildId: 'measure-newer-build' }) }),
      );
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      const prompt = page.locator('.update-prompt');
      try {
        await prompt.waitFor({ timeout: 5000 });
        await prompt.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
      } catch {
        process.stderr.write('update: no pop-up. Start the dev server with VITE_UPDATE_CHECK=on.\n');
      }
    }
    out.screens[s.key][vp] = await page.evaluate(collect, [scope, s.detail ?? null, s.parts ?? []]);
    if (s.action === 'decline') await page.getByRole('button', { name: 'Undo' }).first().click(); // nothing is sent
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${s.key}-${vp}.png` });
    await page.close();
  }
}
await browser.close();
process.stdout.write(JSON.stringify(out, null, 1));
