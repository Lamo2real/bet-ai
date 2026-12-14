#!/usr/bin/env node
/**
 * Frame budget check for opening the ACCEPT BET sheet (confirm step) on a phone.
 *
 * Not part of CI: frame timing on shared runners is too noisy to gate on. Run it by hand against a
 * running dev stack (DEMO data) after any change to the sheet, the glass or the pick card:
 *
 *   node apps/web/scripts/measure-accept-sheet.mjs --url http://localhost:5173 [--runs 7] [--rate 4]
 *     [--width 390] [--height 844] [--mobile false] [--trace out.json] [--json out.json] [--css 'rule']
 *
 * Method: Chromium through Playwright, a 390 x 844 phone (device scale 3, touch, mobile; or with
 * --mobile false a narrow window with a fine pointer at device scale 1), CPU
 * throttled with CDP Emulation.setCPUThrottlingRate. Per run: open /picks, bring the first awaiting
 * card's Accept bet button on screen, wait 1.5 s at rest, then record every requestAnimationFrame
 * timestamp, click Accept bet, wait until the sheet is settled (data-state="open"), keep recording
 * for 1,000 ms, then close the sheet with Cancel. Frame time = gap between consecutive rAF callbacks.
 *
 * Reported per run, then the median over runs:
 * - click: the Event Timing duration of the click (input delay, handlers, React work and the
 *   next paint), its processing part, and the longest rAF gap in the 150 ms after the click;
 * - entrance: frames from the click to settle;
 * - after settle: frames 0 to 1,000 ms after settle (p95, max, count over 20 ms), and the
 *   400 to 1,000 ms window on its own.
 * With --trace, the last run also records a Chromium trace and prints the main thread task that ran
 * the click and the main thread part of the frame after it.
 * DEMO picks expire after about 10 minutes: reseed (`python -m betai.seed.cli --reset`) before a long
 * batch. Event Timing durations come in 8 ms steps and move with machine load, so compare medians of
 * the same batch (before and after back to back), never numbers from different days.
 * It clicks Cancel only: nothing is ever accepted.
 */
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true']);
    return acc;
  }, []),
);
const URL_BASE = args.url ?? 'http://localhost:5173';
const RUNS = Number(args.runs ?? 7);
const RATE = Number(args.rate ?? 4);
const WIDTH = Number(args.width ?? 390);
const HEIGHT = Number(args.height ?? 844);
const TRACE = args.trace;
// --mobile false measures a narrow desktop window instead (fine pointer, no touch, dpr 1).
const MOBILE = args.mobile !== 'false';
const DPR = Number(args.dpr ?? (MOBILE ? 3 : 1));

function pct(sorted, p) {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, i)];
}
function stats(frames) {
  const s = [...frames].sort((a, b) => a - b);
  return {
    n: s.length,
    p50: +pct(s, 50).toFixed(1),
    p95: +pct(s, 95).toFixed(1),
    max: +(s[s.length - 1] ?? 0).toFixed(1),
    over20: s.filter((f) => f > 20).length,
  };
}
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/**
 * From a trace: the main thread task that ran the click (handlers, React render and commit, effects
 * and any forced style or layout), and the main thread work of the frame right after it.
 */
function clickTaskFromTrace(file) {
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const events = Array.isArray(data) ? data : data.traceEvents;
  const click = events.filter((e) => e.name === 'EventDispatch' && e.args?.data?.type === 'click').at(-1);
  if (!click) return null;
  const same = (e) => e.pid === click.pid && e.tid === click.tid && e.ph === 'X';
  const task = events.find((e) => same(e) && e.name === 'RunTask' && e.ts <= click.ts && e.ts + e.dur >= click.ts + click.dur);
  const frame = events.find((e) => same(e) && e.name === 'ProxyMain::BeginMainFrame' && e.ts >= (task ? task.ts + task.dur : click.ts));
  return {
    clickTaskMs: task ? +(task.dur / 1000).toFixed(1) : null,
    clickHandlerMs: +(click.dur / 1000).toFixed(1),
    nextFrameMainMs: frame ? +(frame.dur / 1000).toFixed(1) : null,
  };
}

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: WIDTH, height: HEIGHT },
  deviceScaleFactor: DPR,
  isMobile: MOBILE,
  hasTouch: MOBILE,
});
const page = await context.newPage();
const cdp = await context.newCDPSession(page);

const results = [];
for (let run = 0; run < RUNS; run++) {
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await page.goto(`${URL_BASE}/picks`);
  const accept = page.locator('article.rec-card[data-status="AWAITING_USER"]').first().getByRole('button', { name: /accept bet/i });
  await accept.waitFor({ state: 'visible', timeout: 30_000 });
  await accept.scrollIntoViewIfNeeded();
  // --css injects a style rule, for trying a change without a rebuild (experiments only).
  if (args.css) await page.addStyleTag({ content: args.css });
  await page.waitForTimeout(800);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE });
  await page.waitForTimeout(1500);

  await page.evaluate(() => {
    const w = window;
    w.__frames = [];
    w.__events = [];
    w.__longtasks = [];
    w.__settledAt = 0;
    w.__clickAt = 0;
    const tick = (t) => {
      w.__frames.push(t);
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (e.name === 'click' || e.name === 'pointerup' || e.name === 'pointerdown') w.__events.push({ name: e.name, start: e.startTime, duration: e.duration, processing: e.processingEnd - e.processingStart, delay: e.processingStart - e.startTime });
    }).observe({ type: 'event', durationThreshold: 16, buffered: false });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__longtasks.push({ start: e.startTime, duration: e.duration });
    }).observe({ type: 'longtask', buffered: false });
    // Settle time: the first frame the sheet carries data-state="open".
    const mo = new MutationObserver(() => {
      const sheet = document.querySelector('.accept-sheet');
      if (sheet && sheet.getAttribute('data-state') === 'open' && !w.__settledAt) w.__settledAt = performance.now();
    });
    mo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-state'], childList: true });
    document.addEventListener('click', () => { if (!w.__clickAt) w.__clickAt = performance.now(); }, { capture: true, once: true });
  });
  await page.waitForTimeout(300);
  const box = await accept.boundingBox();

  const tracing = TRACE && run === RUNS - 1;
  if (tracing) await browser.startTracing(page, { path: TRACE, screenshots: false, categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'disabled-by-default-devtools.timeline.stack', 'blink', 'cc', 'gpu', 'viz'] });

  // Click by coordinates (a tap on touch), so no Playwright locator work runs in the page during the frames.
  if (MOBILE) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => window.__settledAt > 0, null, { timeout: 10_000, polling: 250 });
  await page.waitForTimeout(1200);
  if (tracing) {
    await browser.stopTracing();
    console.log(`trace: ${JSON.stringify(clickTaskFromTrace(TRACE))}`);
  }

  const raw = await page.evaluate(() => {
    const w = window;
    w.__stop = true;
    return { frames: w.__frames, events: w.__events, longtasks: w.__longtasks, settledAt: w.__settledAt, clickAt: w.__clickAt };
  });
  const gaps = [];
  for (let i = 1; i < raw.frames.length; i++) gaps.push({ at: raw.frames[i], d: raw.frames[i] - raw.frames[i - 1] });
  // The click frame: the longest frame that ends within 150 ms of the click.
  const clickGaps = gaps.filter((g) => g.at > raw.clickAt && g.at <= raw.clickAt + 150).map((g) => g.d);
  const entrance = gaps.filter((g) => g.at > raw.clickAt && g.at <= raw.settledAt).map((g) => g.d);
  const after = gaps.filter((g) => g.at > raw.settledAt && g.at <= raw.settledAt + 1000).map((g) => g.d);
  const late = gaps.filter((g) => g.at > raw.settledAt + 400 && g.at <= raw.settledAt + 1000).map((g) => g.d);
  const click = raw.events.filter((e) => e.name === 'click').sort((a, b) => b.duration - a.duration)[0];
  const r = {
    clickEvent: click ? Math.round(click.duration) : 0,
    clickProcessing: click ? Math.round(click.processing) : 0,
    clickDelay: click ? Math.round(click.delay) : 0,
    // What is left after the handlers: style, layout, paint and compositing of the first frame.
    clickPresentation: click ? Math.round(click.duration - click.delay - click.processing) : 0,
    clickFrame: clickGaps.length ? +Math.max(...clickGaps).toFixed(1) : 0,
    settleMs: Math.round(raw.settledAt - raw.clickAt),
    entrance: stats(entrance),
    after: stats(after),
    late: stats(late),
    longtasks: raw.longtasks.filter((t) => t.start >= raw.clickAt - 50).map((t) => `${Math.round(t.start - raw.clickAt)}+${Math.round(t.duration)}`),
  };
  results.push(r);
  console.log(`run ${run + 1}: ${JSON.stringify(r)}`);

  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await page.locator('.accept-sheet').getByRole('button', { name: 'Cancel' }).click();
  await page.locator('.accept-sheet').waitFor({ state: 'detached' });
}

const all = (pick) => median(results.map(pick));
const summary = {
  method: `Chromium ${browser.version()}, ${WIDTH}x${HEIGHT} dpr ${DPR}${MOBILE ? ' mobile touch' : ' fine pointer'}, CPU ${RATE}x, ${RUNS} runs, medians`,
  clickEventMs: all((r) => r.clickEvent),
  clickProcessingMs: all((r) => r.clickProcessing),
  clickDelayMs: all((r) => r.clickDelay),
  clickPresentationMs: all((r) => r.clickPresentation),
  clickFrameMs: all((r) => r.clickFrame),
  settleMs: all((r) => r.settleMs),
  entranceP95: all((r) => r.entrance.p95),
  afterP95: all((r) => r.after.p95),
  afterMax: all((r) => r.after.max),
  afterOver20: all((r) => r.after.over20),
  afterFrames: all((r) => r.after.n),
  lateP95: all((r) => r.late.p95),
  lateOver20: all((r) => r.late.over20),
};
console.log(JSON.stringify(summary, null, 2));
if (args.json) writeFileSync(args.json, JSON.stringify({ summary, results }, null, 2));
await browser.close();
