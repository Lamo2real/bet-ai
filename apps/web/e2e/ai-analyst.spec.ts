import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { awaitingRecs, getSettings, openPage, patchSettings } from './helpers';

/**
 * The AI analyst (ADR 0020): choosing a model in Settings, asking about a pick, and the
 * administrator's AI keys page. No real model is ever called: the e2e API runs with AI_MODE=off and
 * every analyst answer below is mocked in the browser.
 */
const SHOTS = process.env.E2E_SHOTS_DIR;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

const DISCLAIMER = 'AI written, can be wrong, not financial advice.';

function analysis(recId: string, over: Record<string, unknown> = {}) {
  return {
    id: 'e2e-a1',
    recommendationId: recId,
    kind: 'READ',
    provider: 'ANTHROPIC',
    modelId: 'claude-fable-5-2',
    modelName: 'Claude Fable 5.2',
    status: 'PENDING',
    facts: [],
    inferences: [],
    answer: null,
    hidden: 0,
    message: null,
    servedBy: null,
    reused: false,
    disclaimer: DISCLAIMER,
    createdAtUtc: new Date().toISOString(),
    finishedAtUtc: null,
    ...over,
  };
}

async function mockAnalyst(page: Page, recId: string, modelId: string | null, odds = '2.24') {
  let reads = 0;
  const posts: unknown[] = [];
  await page.route('**/v1/ai/usage', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        modelId,
        usedToday: 3,
        dailyLimit: 20,
        keys: [
          { provider: 'ANTHROPIC', ready: true },
          { provider: 'OPENAI', ready: false },
        ],
      },
    }),
  );
  await page.route(`**/v1/recommendations/${recId}/analysis`, async (route) => {
    if (route.request().method() === 'POST') {
      posts.push(route.request().postDataJSON());
      return route.fulfill({ status: 202, json: analysis(recId) });
    }
    return route.fulfill({ json: { analyses: [] } });
  });
  await page.route(`**/v1/recommendations/${recId}/analysis/e2e-a1`, (route) => {
    reads += 1;
    if (reads < 2) return route.fulfill({ json: analysis(recId) });
    return route.fulfill({
      json: analysis(recId, {
        status: 'DONE',
        servedBy: 'claude-fable-5-2',
        finishedAtUtc: new Date().toISOString(),
        facts: [
          { key: 'odds', label: 'Odds', value: odds, text: `The bookmaker offers ${odds} on this pick.` },
          { key: 'confidence', label: 'Confidence (1 to 100)', value: '68', text: 'Our confidence is 68 out of 100.' },
        ],
        inferences: ['The estimated edge is small, so a few bad results in a row would not be surprising.'],
        answer: 'A careful pick with a small edge. It is fine to skip it.',
      }),
    });
  });
  return posts;
}

test.describe('AI analyst', () => {
  test('settings: every model is listed by provider and one click saves it', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const before = (await getSettings()).picks.aiModel ?? null;
    try {
      await openPage(page, '/settings/picks/ai');
      const group = page.locator('[data-whatsnew="ai-model"]');
      await expect(group.getByRole('group', { name: 'Anthropic (Claude)' })).toBeVisible();
      await expect(group.getByRole('group', { name: 'OpenAI (GPT)' })).toBeVisible();
      for (const name of ['Claude Fable 5.2', 'Claude Fable 5.1', 'Claude Opus 5.5', 'GPT-6.3 Astra']) {
        await expect(group.getByText(name, { exact: true })).toBeVisible();
      }
      await group.getByText('GPT-6.3 Astra', { exact: true }).click();
      await expect.poll(async () => (await getSettings()).picks.aiModel).toBe('gpt-6.3-astra');
      await group.getByText('Claude Fable 5.2', { exact: true }).click();
      await expect.poll(async () => (await getSettings()).picks.aiModel).toBe('claude-fable-5-2');
      await expect(page.getByRole('radio', { name: /Claude Fable 5\.2/ })).toBeChecked();
      expect((await new AxeBuilder({ page }).analyze()).violations.filter((v) => v.impact === 'critical' || v.impact === 'serious')).toEqual([]);
      await shot(page, 'settings-ai-model-desktop');
      await page.setViewportSize({ width: 390, height: 844 });
      await openPage(page, '/settings/picks/ai');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await shot(page, 'settings-ai-model-phone');
    } finally {
      await patchSettings({ picks: { aiModel: before } });
    }
  });

  test('pick detail: asks for a read and shows the Fact apart from the AI guess with the disclaimer', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const rec = (await awaitingRecs())[0]!;
    const odds = String(rec.quote.odds);
    const posts = await mockAnalyst(page, rec.id, 'claude-fable-5-2', odds);
    await openPage(page, `/picks/${rec.id}`, 'Pick details');
    // A link near the top jumps to the AI section.
    await page.getByRole('link', { name: 'Ask the AI about this pick' }).click();
    await expect(page.locator('#ai-analyst-title')).toBeFocused();
    const panel = page.locator('[data-whatsnew="ai-analyst"]');
    await expect(panel).toContainText(DISCLAIMER);
    await panel.getByRole('button', { name: 'Ask the AI for a read' }).click();
    expect(posts).toEqual([{ kind: 'READ' }]);
    await expect(panel.getByText(`The bookmaker offers ${odds} on this pick.`)).toBeVisible({ timeout: 15_000 });
    await expect(panel.getByText('Fact', { exact: true })).toBeVisible();
    await expect(panel.getByText("AI's guess", { exact: true }).first()).toBeVisible();
    await expect(panel.locator('.ai-answer__list li').first()).toContainText(`Odds: ${odds}`);
    await expect(panel).toContainText('Answered by Claude Fable 5.2.');
    await expect(panel).toContainText('Do not type personal details');
    // The panel offers no way to accept, skip or change a bet.
    await expect(panel.getByRole('button', { name: /accept|skip|bet/i })).toHaveCount(0);
    expect((await new AxeBuilder({ page }).include('#ai-analyst').analyze()).violations).toEqual([]);
    await panel.scrollIntoViewIfNeeded();
    await shot(page, 'pick-detail-ai-desktop');
    await page.setViewportSize({ width: 390, height: 844 });
    await openPage(page, `/picks/${rec.id}`, 'Pick details');
    await panel.getByRole('button', { name: 'Ask the AI for a read' }).click();
    await expect(panel.getByText(`The bookmaker offers ${odds} on this pick.`)).toBeVisible({ timeout: 15_000 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await panel.scrollIntoViewIfNeeded();
    await shot(page, 'pick-detail-ai-phone');
  });

  test('pick detail: without a model it links to the setting', async ({ page }) => {
    const rec = (await awaitingRecs())[0]!;
    await mockAnalyst(page, rec.id, null);
    await openPage(page, `/picks/${rec.id}`, 'Pick details');
    const link = page.getByRole('link', { name: 'Choose one in Settings' });
    await expect(link).toHaveAttribute('href', '/settings/picks/ai#leaf-picks-aiModel');
    await shot(page, 'pick-detail-ai-no-model');
  });

  test('admin: a key is saved, shown only as set with its last 4 characters, then removed', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // A made-up test value for the local stand-in (kept in memory only, AI_MODE=off).
    const fake = `e2e-not-a-real-key-${Date.now()}-wxyz`;
    await openPage(page, '/admin/ai', 'AI keys and limits');
    const card = page.locator('.adm-ai-key', { hasText: 'Anthropic (Claude)' });
    await expect(card).toContainText('Not set');
    const box = card.getByLabel('Anthropic (Claude) key');
    await expect(box).toHaveAttribute('type', 'password');
    await box.fill(fake);
    await card.getByRole('button', { name: 'Save key' }).click();
    await expect(card).toContainText('Set (ending wxyz)');
    await expect(card.getByLabel('New Anthropic (Claude) key')).toHaveValue('');
    expect(await page.content()).not.toContain(fake);
    await expect(page.getByText(/Used today: \d+\. Used this month: \d+ of \d+\./)).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations.filter((v) => v.impact === 'critical' || v.impact === 'serious')).toEqual([]);
    await shot(page, 'admin-ai-keys-desktop');
    await card.getByRole('button', { name: 'Remove key' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Remove the Anthropic (Claude) key?' });
    await dialog.getByRole('button', { name: 'Yes, remove the key' }).click();
    await expect(card).toContainText('Not set');
    await page.setViewportSize({ width: 390, height: 844 });
    await openPage(page, '/admin/ai', 'AI keys and limits');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await shot(page, 'admin-ai-keys-phone');
  });
});
