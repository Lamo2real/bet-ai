import AxeBuilder from '@axe-core/playwright';
import { test, type Page } from '@playwright/test';

/** Shared by axe.spec.ts and auth.spec.ts. */
export const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/**
 * Runs axe and returns one readable line per violation. Scans the whole page, or only the parts
 * matching `only` (selectors that are on screen) when the rest is scanned elsewhere.
 */
export async function scan(page: Page, only: string[] = []): Promise<string[]> {
  // Let entry animations finish so axe sees the final colours (a fading element reads as low contrast).
  // Only short, finite animations count: the backdrop and countdowns run for a long time on purpose.
  await page.evaluate(async () => {
    const short = (a: Animation) => {
      const t = a.effect?.getComputedTiming();
      return a.playState === 'running' && !!t && Number.isFinite(Number(t.endTime)) && Number(t.endTime) <= 3000;
    };
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const running = document.getAnimations().filter(short);
      if (running.length === 0) return;
      await Promise.race([
        Promise.all(running.map((a) => a.finished.catch(() => undefined))),
        new Promise((r) => setTimeout(r, 500)),
      ]);
    }
  });
  const builder = () => {
    const b = new AxeBuilder({ page });
    for (const sel of only) b.include(sel);
    return b;
  };
  const results = await builder().withTags(WCAG_TAGS).analyze();
  // Second pass, colour contrast only. Every glass surface draws a 1 px decorative rim with a pseudo
  // element (.lg::before and .lg::after in glass.css), and axe gives up on any text under a pseudo
  // element ("needs review"), so on the real page most text is never judged. Hiding only those rims
  // changes no text colour and no surface colour, and lets axe measure the text for real.
  const rims = await page.addStyleTag({ content: '.lg::before, .lg::after { content: none !important; }' });
  const contrast = await builder().withRules(['color-contrast']).analyze();
  await rims.evaluate((el) => (el as Element).remove());
  // A small remainder stays "needs review" even then (text over overlapping boxes, partly covered
  // text, gradients, very short text). It is covered by the manual contrast check; the count is
  // recorded so a rise shows up in the report and the logs.
  const unjudged = contrast.incomplete.reduce((sum, r) => sum + r.nodes.length, 0);
  test.info().annotations.push({ type: 'contrast needs review', description: `${unjudged} nodes on ${page.url()}` });
  console.log(`axe contrast needs review: ${unjudged} nodes on ${page.url()}`);
  return [...results.violations, ...contrast.violations].map(
    (v) => `${v.id} [${v.impact}] ${v.help} (${v.nodes.length}): ${v.nodes
      .slice(0, 3)
      .map((n) => `${n.target.join(' ')} ${n.failureSummary?.split('\n').slice(1, 2).join(' ').trim() ?? ''}`)
      .join(' | ')}`,
  );
}
