// Turns every finished sheet into a ~11 s motion film (dimensional-drawing-motion choreography).
// Usage (repo root): node docs/design/dimensional/tools/build-films.mjs [--render] [key ...]
//   Writes films/<nn>-<key>.html (plays in a browser). With --render it also draws each frame
//   headless with Playwright (1920x1080, 30 fps) and encodes films/<nn>-<key>.mp4 with ffmpeg.
// render(t) is a pure function of time: it never reads the previous frame.
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { SHEET_CSS } from './kit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..');
const args = process.argv.slice(2);
const RENDER = args.includes('--render');
const only = args.filter((a) => !a.startsWith('--'));
mkdirSync(join(ROOT, 'films'), { recursive: true });

const FPS = 30;
const LENGTH = 11; // seconds on screen

// Scene timeline in scene seconds (screen time = scene time x 0.85).
// [group prefix, start, duration]
const TIMELINE = [
  ['plan-phone', 0.1, 2.2],
  ['plan-tablet', 2.3, 1.0],
  ['plan-desktop', 2.9, 1.2],
  ['exploded', 4.3, 1.6],
  ['detail-', 5.2, 1.9],
  ['frame', 7.2, 0.6],
  ['notes', 7.4, 0.8],
  ['tables', 7.7, 1.0],
  ['nested', 8.0, 0.5],
  ['radii', 8.2, 0.5],
  ['envelope', 8.4, 0.5],
  ['type', 8.6, 0.5],
];
// Camera keys in film units (viewBox 1900 x 1060, sheet shifted 100 right). Scene seconds.
const CAM = [
  { t: 0, cx: 560, cy: 300, z: 2.5 },
  { t: 1.9, cx: 560, cy: 330, z: 2.35 },
  { t: 3.9, cx: 1000, cy: 360, z: 1.45 },
  { t: 4.6, cx: 1000, cy: 380, z: 1.4 },
  { t: 6.6, cx: 650, cy: 740, z: 1.45 },
  { t: 7.4, cx: 650, cy: 740, z: 1.4 },
  { t: 9.2, cx: 950, cy: 530, z: 1.0 },
  { t: 13, cx: 950, cy: 530, z: 0.988 },
];

// Per-film camera: the opening close-up goes to the most telling part of that sheet.
// 012: the phone pop-up and the bottom bar it must clear (KO, UO), not the top bar.
const CAMS = {
  '012-update.html': [{ t: 0, cx: 555, cy: 420, z: 2.5 }, { t: 1.9, cx: 555, cy: 400, z: 2.35 }, ...CAM.slice(2)],
};

const PLAYER = (timeline, cam) => `
const TL = ${JSON.stringify(timeline)};
const CAM = ${JSON.stringify(cam)};
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const eio = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
const eo = (p) => 1 - Math.pow(1 - p, 3);
const lerp = (a, b, p) => a + (b - a) * p;
const q = (v) => Math.round(v * 400) / 400;
const cam = document.getElementById('cam');
const els = [...document.querySelectorAll('[data-o]')];
// windows: each element gets [start, dur] from its group's slot and its order inside the group
const groups = {};
for (const el of els) (groups[el.dataset.g] ??= []).push(el);
for (const [g, list] of Object.entries(groups)) {
  const slot = TL.find(([p]) => g.startsWith(p)) ?? ['', 7.4, 1];
  const n = list.length;
  list.forEach((el, i) => { el._s = slot[1] + (n > 1 ? (i / (n - 1)) * slot[2] * 0.75 : 0); el._d = Math.min(0.45, 0.12 + slot[2] * 0.25); });
}
for (const el of els) {
  if (el.dataset.k === 'd') { el.style.strokeDasharray = '1 2'; }
  el._last = '';
}
const layers = [...document.querySelectorAll('g.layer')].map((g, i) => ({ g, z: +g.dataset.z, m: g.getAttribute('transform').match(/[-\\d.]+/g).map(Number), i }));
function camAt(t) {
  let a = CAM[0], b = CAM[CAM.length - 1];
  for (let i = 0; i < CAM.length - 1; i++) if (t >= CAM[i].t && t <= CAM[i + 1].t) { a = CAM[i]; b = CAM[i + 1]; break; }
  if (t > CAM[CAM.length - 1].t) a = b;
  const p = a === b ? 1 : eio(clamp01((t - a.t) / (b.t - a.t)));
  return { cx: lerp(a.cx, b.cx, p), cy: lerp(a.cy, b.cy, p), z: Math.exp(lerp(Math.log(a.z), Math.log(b.z), p)) };
}
window.render = function (tScreen) {
  const t = tScreen / 0.85;
  const c = camAt(t);
  cam.setAttribute('transform', 'translate(' + q(950 - c.cx * c.z) + ' ' + q(530 - c.cy * c.z) + ') scale(' + q(c.z) + ')');
  for (const el of els) {
    const p = clamp01((t - el._s) / el._d);
    let v;
    if (el.dataset.k === 'd') {
      const pe = eio(p);
      const fill = clamp01((p - 0.55) / 0.45);
      v = q(1 - pe) + '|' + q(fill) + '|' + (p > 0 ? 1 : 0);
      if (v !== el._last) { el.style.strokeDashoffset = q(1 - pe); el.style.fillOpacity = q(fill); el.style.opacity = p > 0 ? 1 : 0; }
    } else {
      v = q(eo(p));
      if (v !== el._last) el.style.opacity = v;
    }
    el._last = v;
  }
  // layers lift: from flat (z = 0) to their height, one after another
  for (const L of layers) {
    const p = eio(clamp01((t - 4.4 - L.i * 0.12) / 1.1));
    const m = L.m.slice();
    m[5] = m[5] + L.z * (1 - p);
    L.g.setAttribute('transform', 'matrix(' + m.map((v) => q(v)).join(' ') + ')');
  }
};
window.LENGTH = ${LENGTH};
if (!new URLSearchParams(location.search).has('still')) {
  const t0 = performance.now();
  const loop = () => { const t = ((performance.now() - t0) / 1000) % (window.LENGTH + 1.5); window.render(Math.min(t, window.LENGTH)); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
} else window.render(0);
`;

function film(sheetHtml, title, cam = CAM) {
  const svgInner = sheetHtml.match(/<svg class="dw"[^>]*>([\s\S]*?)<\/svg>/)[1];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title} · motion</title>
<style>
:root{color-scheme:light}
html,body{margin:0;background:#fff;overflow:hidden}
svg{display:block;width:100vw;height:100vh}
${SHEET_CSS}
</style></head><body>
<svg class="dw" viewBox="0 0 1900 1060" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">
<rect width="1900" height="1060" fill="#fff"/>
<g id="cam"><g transform="translate(100 0)">
${svgInner}
</g></g>
</svg>
<script>${PLAYER(TIMELINE, cam)}</script>
</body></html>`;
}

const index = JSON.parse(readFileSync(join(ROOT, 'sheets', 'index.json'), 'utf8'));
const todo = index.filter((s) => !only.length || only.some((k) => s.file.includes(k)));
for (const s of todo) {
  const html = film(readFileSync(join(ROOT, 'sheets', s.file), 'utf8'), s.title, CAMS[s.file]);
  writeFileSync(join(ROOT, 'films', s.file), html);
}
console.log(`wrote ${todo.length} film pages`);

if (RENDER) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  for (const s of todo) {
    const dir = join(tmpdir(), `dw-film-${s.file}`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    await page.goto('file://' + join(ROOT, 'films', s.file) + '?still');
    await page.evaluate(() => document.fonts.ready);
    const frames = LENGTH * FPS;
    for (let f = 0; f < frames; f++) {
      await page.evaluate((t) => window.render(t), f / FPS);
      await page.screenshot({ path: join(dir, `f${String(f).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 90 });
    }
    const out = join(ROOT, 'films', s.file.replace('.html', '.mp4'));
    const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(dir, 'f%04d.jpg'),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '26', '-preset', 'slow', '-movflags', '+faststart', out]);
    if (r.status !== 0) throw new Error(r.stderr.toString());
    rmSync(dir, { recursive: true, force: true });
    console.log('rendered', out, readdirSync(join(ROOT, 'films')).length);
  }
  await browser.close();
}
