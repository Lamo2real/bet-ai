import { expect, test, type Page } from '@playwright/test';
import { animationStarts, clearMotion, recordMotion, rewriteJson, stopRewrites } from './intercept';
import { openPage } from './helpers';

/**
 * Live matches in a real browser: the once-per-tab entrance of a role change row (stagger capped at
 * 200 ms, never replayed by a revisit or a refetch, no movement under reduced motion) and the lineup
 * freshness Expired state. The DEMO answer is changed on the way to the page; added players are made up.
 */

interface RoleChange {
  player: { id: string; name: string; team: string; usualPosition: string };
  matchRole: { position: string; roleDescription: string; certainty: string; source: string; observedAtUtc: string };
}
interface Monitored {
  fixture: { id: string; homeTeam: string; awayTeam: string; kickoffUtc: string; status: string };
  lineupUpdatedAtUtc: string | null;
  roleChanges: RoleChange[];
}
interface FixturesBody {
  fixtures: Monitored[];
}

/** Made-up DEMO players for the extra rows. */
const EXTRA = ['Ansel Quarrie', 'Bram Ottley', 'Corin Haskett', 'Dace Morrow', 'Elio Fenwright', 'Fenn Halloway', 'Gage Tolliver'];
const LATE = 'Hale Brandvik';

function extraRow(base: RoleChange, name: string, n: number, team: string): RoleChange {
  return {
    player: { ...base.player, id: `00000000-0000-4000-8000-00000000e${String(n).padStart(3, '0')}`, name, team },
    matchRole: { ...base.matchRole, source: 'DEMO official team sheet' },
  };
}

/** The earliest upcoming match that already has a role change. */
function target(body: FixturesBody): Monitored {
  const list = [...body.fixtures]
    .filter((m) => m.fixture.status === 'SCHEDULED' && m.roleChanges.length > 0)
    .sort((a, b) => a.fixture.kickoffUtc.localeCompare(b.fixture.kickoffUtc));
  if (!list[0]) throw new Error('the DEMO seed has no upcoming match with a role change');
  return list[0];
}

const cardOf = (page: Page, m: Monitored) =>
  page.locator('main article.live-card', { has: page.locator('.live-card__match', { hasText: m.fixture.homeTeam }) }).filter({
    hasText: m.fixture.awayTeam,
  });

test.afterEach(({ page }) => stopRewrites(page));

test.describe('Live: a role change that is new in the tab', () => {
  test('rises in once with a capped stagger; a revisit and a refetch do not replay it', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await recordMotion(page);
    await page.clock.install();

    let arrive = false;
    let picked: Monitored | null = null;
    const fixtures = await rewriteJson<FixturesBody>(page, '/v1/fixtures', (body) => {
      const m = target(body);
      const base = m.roleChanges[0]!;
      m.roleChanges.push(...EXTRA.map((name, i) => extraRow(base, name, i + 1, m.fixture.homeTeam)));
      if (arrive) m.roleChanges.push(extraRow(base, LATE, 99, m.fixture.homeTeam));
      picked ??= structuredClone(m);
      return body;
    });

    await openPage(page, '/live', 'Live matches');
    const rows = page.locator('main .live-role');
    const total = await rows.count();
    expect(total).toBeGreaterThan(EXTRA.length);
    // The first visit in a tab: every row is new and enters once.
    await expect(page.locator('main .live-role[data-enter]')).toHaveCount(total);

    // The stagger is per card and stops growing at 200 ms (40 ms steps).
    const card = cardOf(page, picked!);
    const delays = await card
      .locator('.live-role')
      .evaluateAll((els) => els.map((el) => parseFloat((el as HTMLElement).style.getPropertyValue('--enter-delay'))));
    expect(delays.length).toBe(picked!.roleChanges.length);
    expect(delays.slice(0, 6)).toEqual([0, 40, 80, 120, 160, 200]);
    expect(Math.max(...delays), 'the stagger is capped').toBe(200);

    // Each row starts its rise exactly once.
    await expect.poll(async () => (await animationStarts(page, 'enter-rise', '.live-role')).length).toBe(total);
    const firstStarts = await animationStarts(page, 'enter-rise', '.live-role');
    for (const name of EXTRA) expect(firstStarts.filter((t) => t.includes(name)), name).toHaveLength(1);
    const kinds = await rows.first().evaluate((el) => ({
      iterations: getComputedStyle(el).animationIterationCount,
      rule: getComputedStyle(el, '::before').animationName,
    }));
    expect(kinds.iterations, 'nothing on Live loops').toBe('1');
    expect(kinds.rule).toBe('live-rule-draw');

    // A revisit in the same tab (client side navigation): nothing enters again.
    await clearMotion(page);
    await page.getByRole('link', { name: 'Home' }).first().click();
    await expect(page.locator('h1')).toHaveText('Home');
    await page.getByRole('link', { name: /Live matches/ }).first().click();
    await expect(page.locator('h1')).toHaveText('Live matches');
    await expect(rows).toHaveCount(total);
    await expect(page.locator('main .live-role[data-enter]')).toHaveCount(0);

    // A refetch (every 60 s) brings one more row: only that row enters, at the start of the stagger.
    arrive = true;
    const before = fixtures.calls();
    await page.clock.fastForward('01:01');
    await fixtures.waitForCall(before);
    await expect(rows).toHaveCount(total + 1);
    const late = page.locator('main .live-role', { hasText: LATE });
    await expect(late).toHaveAttribute('data-enter', '');
    expect(await late.evaluate((el) => (el as HTMLElement).style.getPropertyValue('--enter-delay'))).toBe('0ms');
    await expect(page.locator('main .live-role[data-enter]')).toHaveCount(1);
    await expect.poll(async () => (await animationStarts(page, 'enter-rise', '.live-role')).length).toBe(1);
    expect((await animationStarts(page, 'enter-rise', '.live-role'))[0]).toContain(LATE);

    // A second refetch with the same rows replays nothing.
    await clearMotion(page);
    const again = fixtures.calls();
    await page.clock.fastForward('01:01');
    await fixtures.waitForCall(again);
    await expect(rows).toHaveCount(total + 1);
    // Give a replay (if there were one) a frame to start before reading the record.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    expect(await animationStarts(page, 'enter-rise', '.live-role')).toEqual([]);
  });

  test('reduced motion: a new row fades in with no movement and the rule is simply there', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openPage(page, '/live', 'Live matches');
    const rows = page.locator('main .live-role[data-enter]');
    expect(await rows.count()).toBeGreaterThan(0);
    const all = await rows.evaluateAll((els) =>
      els.map((el) => ({
        name: getComputedStyle(el).animationName,
        rule: getComputedStyle(el, '::before').animationName,
        // What the running (or finished, filled) animations change: opacity only, never transform.
        props: el
          .getAnimations()
          .flatMap((a) => ((a.effect as KeyframeEffect | null)?.getKeyframes() ?? []).flatMap((k) => Object.keys(k)))
          .filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)),
      })),
    );
    for (const r of all) {
      expect(r.name).toBe('fade-only');
      expect(r.rule).toBe('none');
      expect(r.props.every((p) => p === 'opacity'), `animated: ${r.props.join(', ')}`).toBe(true);
    }
    // At rest the rows sit exactly in their place.
    await expect
      .poll(() => rows.evaluateAll((els) => els.every((el) => getComputedStyle(el).transform === 'none')))
      .toBe(true);
  });
});

test.describe('Live: lineup freshness', () => {
  const HOUR = 3_600_000;
  const MIN = 60_000;

  test('a lineup older than its fresh window says Expired, with an icon and words', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    let picked: Monitored | null = null;
    await rewriteJson<FixturesBody>(page, '/v1/fixtures', (body) => {
      const m = target(body);
      // Kick-off in 3 hours, so the 6 hour window applies; the news is 6 hours 5 minutes old.
      const now = Date.now();
      m.fixture.kickoffUtc = new Date(now + 3 * HOUR).toISOString();
      m.lineupUpdatedAtUtc = new Date(now - 6 * HOUR - 5 * MIN).toISOString();
      picked ??= structuredClone(m);
      return body;
    });
    await openPage(page, '/live', 'Live matches');
    const card = cardOf(page, picked!);
    const fresh = card.locator('.live-fresh');
    await expect(fresh).toHaveClass(/is-expired/);
    await expect(fresh.locator('.live-fresh__words')).toContainText('Expired.');
    await expect(fresh.locator('.live-fresh__words')).toContainText('waiting for newer news');
    await expect(fresh.locator('.live-fresh__words svg')).toHaveAttribute('aria-hidden', 'true');
    // The hairline is full and hidden from screen readers (the words say it).
    const line = fresh.locator('.live-fresh__line');
    await expect(line).toHaveAttribute('aria-hidden', 'true');
    expect(await line.evaluate((el) => (el as HTMLElement).style.getPropertyValue('--p'))).toBe('1');
    // Other matches with recent news are not marked.
    await expect(page.locator('main .live-fresh.is-expired')).toHaveCount(1);
  });

  test('a lineup turns Expired in place while the page is open, without a reload', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.install();
    let picked: Monitored | null = null;
    let kickoff = '';
    let updated = '';
    await rewriteJson<FixturesBody>(page, '/v1/fixtures', (body) => {
      const m = target(body);
      if (!kickoff) {
        const now = Date.now();
        kickoff = new Date(now + 3 * HOUR).toISOString();
        // 30 seconds short of the 6 hour window: shown as fresh now.
        updated = new Date(now - 6 * HOUR + 30_000).toISOString();
      }
      m.fixture.kickoffUtc = kickoff;
      m.lineupUpdatedAtUtc = updated;
      picked ??= structuredClone(m);
      return body;
    });
    await openPage(page, '/live', 'Live matches');
    const fresh = cardOf(page, picked!).locator('.live-fresh');
    await expect(fresh).toBeVisible();
    await expect(fresh).not.toHaveClass(/is-expired/);
    const box = await cardOf(page, picked!).boundingBox();

    await page.clock.fastForward('02:00');
    await expect(fresh).toHaveClass(/is-expired/);
    await expect(fresh).toContainText('Expired.');
    // Same card, same place: the state changes in place.
    const after = await cardOf(page, picked!).boundingBox();
    expect(after?.y).toBeCloseTo(box!.y, 0);
  });
});
