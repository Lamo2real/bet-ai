// Builds one dimensional drawing sheet per screen from measurements.json.
// Usage (repo root): node docs/design/dimensional/tools/build-sheets.mjs
// Output: docs/design/dimensional/sheets/<nn>-<key>.html (plain HTML + inline SVG, no scripts).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeSheet, SHEET_CSS, stackedPair } from './kit.mjs';
import { SHEETS, TOKENS } from './sheets.config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..');
const M = JSON.parse(readFileSync(join(ROOT, 'measurements.json'), 'utf8'));
const DATE = M.measuredAt.slice(0, 10);
mkdirSync(join(ROOT, 'sheets'), { recursive: true });

const r1 = (v) => Math.round(v * 10) / 10;

/** Slot name from a measured element: architecture words, never content. */
export function slotName(el) {
  const [tag, ...cls] = el.name.split('.');
  const c = cls.join(' ');
  if (/btn--accept/.test(c)) return 'PRIMARY ACTION';
  if (/btn--decline/.test(c)) return 'SECONDARY ACTION';
  if (/icon-button/.test(c)) return 'ICON ACTION';
  if (/btn/.test(c) || tag === 'button' || tag === 'a') return 'ACTION · HUG';
  if (/chip|badge/.test(c)) return 'CHIP · HUG';
  if (/icon|tile|mark/.test(c)) return 'LEAD';
  if (/^h[1-4]$/.test(tag)) return 'TITLE SLOT';
  if (/head|top|bar/.test(c)) return 'HEADER SLOT';
  if (/actions|decide/.test(c)) return 'ACTION ROW';
  if (/meta|facts|stats|numbers/.test(c)) return 'META SLOT · WRAPS';
  if (tag === 'ul' || tag === 'ol' || /list|rows|grid/.test(c)) return 'LIST SLOT · FILL';
  if (tag === 'table' || /table/.test(c)) return 'TABLE SLOT · SCROLLS';
  if (tag === 'p' || /text|desc|summary|body/.test(c)) return 'TEXT SLOT · FLEX';
  if (/more|disclosure|details/.test(c) || tag === 'details') return 'DISCLOSURE SLOT';
  if (tag === 'nav') return 'NAV SURFACE';
  if (tag === 'section' || /section/.test(c)) return 'SECTION SLOT';
  return 'CONTENT SLOT · FILL';
}

function planView(S, d, ox, oy, sc, vp, cfg) {
  const [vw, vh] = d.viewport;
  const W = vw * sc, H = vh * sc;
  const X = (v) => ox + v * sc, Y = (v) => oy + v * sc;
  S.g(`plan-${vp}`);
  S.rect(ox, oy, W, H, 0, 'obj');
  // navigation surface and its items
  if (d.nav) {
    const nv = d.nav;
    S.rect(X(nv.x), Y(nv.y), nv.w * sc, Math.min(nv.h, vh - nv.y - 2) * sc, nv.radius * sc, 'obj2');
    for (const it of d.navItems) {
      if (it.y + it.h > vh || it.h < 20) continue;
      S.rect(X(it.x), Y(it.y), it.w * sc, it.h * sc, Math.min(it.radius, it.h / 2) * sc, 'hug');
    }
  }
  // top bar
  if (d.topbar) {
    const t = d.topbar;
    S.rect(X(t.x), Y(t.y), t.w * sc, t.h * sc, 0, 'slot');
    if (t.w * sc > 90) S.text(X(t.x) + 4, Y(t.y) + 10, 'TITLE SLOT · H1 · HUG', 'slott', 'start');
  }
  // page structure (first screen only)
  const scrim = cfg.overlay;
  if (scrim) S.rect(ox, oy, W, H, 0, 'phantom');
  const blocks = scrim ? [] : d.blocks.filter((b) => b.depth >= 1 && b.depth <= 4 && b.y < vh - 4 && b.h > 10);
  for (const b of blocks) {
    const hBox = Math.min(b.h, vh - b.y - 2);
    const isGlass = /\.lg\b|lg--/.test(b.name);
    if (b.depth === 1) {
      S.rect(X(b.x), Y(b.y), b.w * sc, hBox * sc, isGlass ? b.radius * sc : 0, isGlass ? 'inset' : 'slot');
      if (b.w * sc > 70 && hBox * sc > 12) S.text(X(b.x) + 4, Y(b.y) + 9, slotName(b), 'slott', 'start');
    } else if (isGlass) {
      S.rect(X(b.x), Y(b.y), b.w * sc, hBox * sc, b.radius * sc, 'inset');
    }
  }
  // overlay: modal over a scrim. float: non-modal card drawn over the page structure.
  if ((scrim || cfg.float) && d.detail) {
    const s = d.detail;
    S.rect(X(s.x), Y(s.y), s.w * sc, Math.min(s.h, vh - s.y) * sc, s.radius * sc, cfg.float ? 'tbl' : 'obj2');
    for (const k of s.kids.filter((k) => k.depth === 1)) S.rect(X(k.x), Y(k.y), k.w * sc, Math.min(k.h, vh - k.y) * sc, 0, 'slot');
  }
  // break line: the page continues below the first screen
  if (d.doc[1] > vh + 4) {
    S.path(`M${ox - 6} ${oy + H - 6}l${W / 2} 0l4 -6l6 12l4 -6l${W / 2 - 8} 0`, 'brk', 'f');
  }
  // dimensions: top chain
  const yA = oy - 14, yB = oy - 32;
  const main = d.main;
  if (!d.nav) {
    // A screen outside the shell (sign-in): the gutter and the card only.
    S.dimH(ox, X(main.x), yA, oy, oy, 'GP', { dx: -2 });
    S.dimH(X(main.x), X(main.x + main.w), yA, oy, oy, 'W · FILL');
  } else if (vp === 'phone') {
    S.dimH(ox, X(main.x), yA, oy, oy, 'GP', { dx: -2 });
    S.dimH(X(main.x), X(main.x + main.w), yA, oy, oy, 'W · FILL');
    S.dimH(X(main.x + main.w), ox + W, yA, oy, oy, 'GP');
    const nv = d.nav;
    S.dimV(Y(nv.y), Y(nv.y + nv.h), ox + W + 14, X(nv.x + nv.w), X(nv.x + nv.w), 'NB', { side: 'r' });
    S.dimV(Y(nv.y + nv.h), oy + H, ox + W + 14, X(nv.x + nv.w), null, 'NI', { side: 'r', dy: 8 });
  } else {
    const nv = d.nav;
    S.dimH(ox, X(nv.x), yA, oy, oy, 'NI', { dx: -4, dy: -10 });
    S.dimH(X(nv.x), X(nv.x + nv.w), yA, oy, oy, vp === 'tablet' ? 'RW' : 'SW');
    S.dimH(X(nv.x + nv.w), X(main.x), yA, oy, oy, vp === 'tablet' ? 'GT' : 'GD', { dy: 0 });
    S.dimH(X(main.x), X(main.x + main.w), yB, oy, oy, vp === 'tablet' ? 'W · FILL' : 'W · FILL ≤ CM');
    S.dimH(X(main.x + main.w), ox + W, yA, oy, oy, vp === 'tablet' ? 'GT' : 'GD');
  }
  // top bar height and first gap, left side
  if (d.topbar) {
    const t = d.topbar;
    S.dimV(Y(t.y), Y(t.y + t.h), ox - 12, X(t.x), X(t.x), `H1${vp[0]}`, { side: 'l' });
    S.dimV(oy, Y(t.y), ox - 12, null, X(t.x), 'S0', { side: 'l', dy: -6 });
  }
  // gap between the first two stacked page blocks
  const pair = stackedPair(d);
  if (pair && !scrim && !cfg.float && pair[1].y < vh) {
    const [a, b] = pair;
    const gap = b.y - (a.y + a.h);
    if (gap > 0) S.dimV(Y(a.y + a.h), Y(b.y), X(a.x + a.w) + 10, X(a.x + a.w), X(b.x + b.w), 'S1', { side: 'r' });
  }
  cfg.planExtra?.(S, d, { X, Y, ox, oy, W, H, vp });
  S.title(ox + W / 2, oy + H + 22, `PLAN · ${vp.toUpperCase()} ${vw}×${vh}`, `SCALE ${r1(sc)}:1 · FIRST SCREEN`);
  return { X, Y };
}

function detailView(S, det, box, label, opts = {}) {
  const sc = Math.min(box.w / det.w, box.h / det.h, opts.maxScale ?? 1.2);
  const ox = box.x + (box.w - det.w * sc) / 2, oy = box.y;
  const X = (v) => ox + (v - det.x) * sc, Y = (v) => oy + (v - det.y) * sc;
  const hClip = Math.min(det.h, box.h / sc);
  S.g(`detail-${label}`);
  // A pill (radius-pill = 999) is drawn with its real corner, half the height.
  const radius = Math.min(det.radius, det.h / 2);
  S.rect(ox, oy, det.w * sc, hClip * sc, radius * sc, 'obj');
  const kids = det.kids.filter((k) => k.y - det.y < hClip - 6);
  for (const k of kids) {
    const kh = Math.min(k.h, det.y + hClip - k.y - 2);
    if (kh <= 2) continue;
    const isAction = /btn|icon-button|chip/.test(k.name);
    const cls = k.depth === 1 ? (isAction ? 'hug' : 'slot') : isAction ? 'hug' : 'phantom';
    // opts.backdrop: a full-size layer behind the slots (the sign-in picture), drawn without a label.
    const backdrop = opts.backdrop?.test(k.name);
    S.rect(X(k.x), Y(k.y), k.w * sc, kh * sc, Math.min(k.radius, k.h / 2) * sc, backdrop ? 'phantom' : cls);
    if (!backdrop && k.depth === 1 && k.w * sc > 60 && kh * sc > 11) S.text(X(k.x) + 4, Y(k.y) + 9, slotName(k), 'slott', 'start');
  }
  const [pt, pr, , pl] = det.pad;
  const d1 = kids.filter((k) => k.depth === 1 && !opts.backdrop?.test(k.name));
  // padding
  const [cBlock, cStart, cEnd] = opts.padCodes ?? ['P1', 'P2', 'P2'];
  if (pt > 0 && d1.length) S.dimV(oy, Y(d1[0].y), ox - 12, ox, X(d1[0].x), cBlock, { side: 'l' });
  if (pl > 0 && d1.length) S.dimH(ox, X(det.x + pl), oy - 12, oy, Y(d1[0].y), cStart, { dx: -2 });
  if (pr > 0) S.dimH(X(det.x + det.w - pr), ox + det.w * sc, oy - 12, oy, oy, cEnd);
  // gap between the first two stacked children
  const stacked = d1.filter((k, i) => i > 0 && k.y >= d1[i - 1].y + d1[i - 1].h - 1);
  if (stacked.length) {
    const b = stacked[0];
    const a = d1[d1.indexOf(b) - 1];
    if (b.y - (a.y + a.h) > 1) S.dimV(Y(a.y + a.h), Y(b.y), ox + det.w * sc + 14, X(a.x + a.w), X(b.x + b.w), opts.gapCode ?? 'S3', { side: 'r' });
  }
  // overall size
  S.dimH(ox, ox + det.w * sc, oy + hClip * sc + 14, oy + hClip * sc, oy + hClip * sc, `W (REF ${det.w})`, { below: true });
  if (radius > 0) S.rad(ox, oy, radius * sc, 'tl', opts.radiusCode ?? 'R1', 22);
  if (hClip < det.h) S.path(`M${ox - 6} ${oy + hClip * sc - 4}l${(det.w * sc) / 2} 0l4 -6l6 12l4 -6l${(det.w * sc) / 2 - 8} 0`, 'brk', 'f');
  S.title(box.x + box.w / 2, oy + hClip * sc + 44, label, `SCALE ${r1(sc)}:1 · MEASURED`);
  return { ox, oy, sc };
}

function exploded(S, x0, y0, layers) {
  S.g('exploded');
  S.title(x0 + 150, y0 - 8, 'EXPLODED · LAYER STACK', 'AXONOMETRIC · NOT TO SCALE');
  const s = 0.72;
  layers.forEach((L, i) => {
    const z = i * 58;
    const tx = x0 + 150, ty = y0 + 300 - z;
    S.raw(`<g class="layer" data-z="${z}" transform="matrix(${0.94 * s} ${0.17 * s} ${-0.34 * s} ${0.47 * s} ${tx} ${ty})">`);
    S.rect(0, 0, 200, 140, L.r ?? 18, L.cls ?? 'obj2');
    for (const k of L.kids ?? []) S.rect(k[0], k[1], k[2], k[3], k[4] ?? 0, k[5] ?? 'slot');
    S.raw('</g>');
    // label + leader on the left (outside the transformed group)
    const lx = x0 + 4, ly = ty + 16;
    S.text(lx, ly - 3, L.name, 'callt', 'start');
    S.line(lx, ly, tx - 40 * s, ly, 'lead');
  });
}

function nestedCorner(S, x, y, nest) {
  S.g('nested');
  const k = nest.k ?? 3;
  const R1 = nest.R1 * k, P = nest.P * k, R2 = (nest.R1 - nest.P) * k;
  const cx = x + R1, cy = y + R1; // shared centre
  S.path(`M${x} ${y + R1 + 40}V${y + R1}A${R1} ${R1} 0 0 1 ${x + R1} ${y}H${x + R1 + 50}`, 'obj');
  if (R2 > 0) S.path(`M${x + P} ${y + R1 + 40}V${y + R1}A${R2} ${R2} 0 0 1 ${x + R1} ${y + P}H${x + R1 + 50}`, 'obj');
  S.line(cx, cy, x + R1 + 60, cy, 'cl');
  S.line(cx, cy, cx, y + R1 + 46, 'cl');
  S.dimH(x, x + P, y + R1 + 52, y + R1 + 40, y + R1 + 40, nest.pCode ?? 'P', { below: true });
  S.callout(cx - R1 * Math.SQRT1_2, cy - R1 * Math.SQRT1_2, x - 6, y - 10, 'R1', -1);
  if (R2 > 0) S.callout(cx - R2 * Math.SQRT1_2, cy - R2 * Math.SQRT1_2, x + R1 + 40, y + 30, 'R2', 1);
  S.title(x + 80, y + R1 + 84, 'DETAIL N · NESTED CORNER', `SCALE ${k}:1 · ${nest.formula}`);
}

function radiusDetails(S, x, y, radii) {
  S.g('radii');
  let xx = x;
  for (const [code, r] of radii) {
    const k = r > 24 ? 1.2 : 2;
    const R = Math.min(r, 40) * k;
    S.path(`M${xx} ${y + R + 10}V${y + R}A${R} ${R} 0 0 1 ${xx + R} ${y}H${xx + R + 10}`, 'obj');
    S.line(xx + R, y + R, xx + R, y + R + 14, 'cl');
    S.text(xx + R / 2 + 6, y + R + 28, code, 'dimt');
    xx += R + 34;
  }
  S.title(x + 100, y + 104, 'DETAIL R · RADII', 'QUARTER ARCS · 2:1 AND 1.2:1');
}

function envelope(S, x, y, sh, code) {
  S.g('envelope');
  const w = 120, h = 66;
  const k = Math.min(1, 30 / sh.E2);
  const E1 = sh.E1 * k, E2 = sh.E2 * k, E3 = sh.E3 * k;
  S.rect(x + E2, y + E1, w, h, 14, 'obj2');
  S.rect(x, y, w + 2 * E2, h + E1 + E3, 14 + E2 / 2, 'env');
  S.dimV(y, y + E1, x + w + 2 * E2 + 12, x + E2 + w, x + E2 + w, 'E1', { side: 'r' });
  S.dimV(y + E1 + h, y + E1 + h + E3, x + w + 2 * E2 + 12, x + E2 + w, x + E2 + w, 'E3', { side: 'r' });
  S.dimH(x, x + E2, y + h + E1 + E3 + 14, y + h + E1 + E3, y + h + E1, 'E2', { below: true });
  S.title(x + w / 2 + E2, y + h + E1 + E3 + 46, `ENVELOPE · ${code}`, `SCALE ${Math.round(k * 100) / 100}:1 · E = BL+SP±Y`);
}

function typeStrip(S, x, y, rows) {
  S.g('type');
  let yy = y;
  for (const [code, px] of rows) {
    const cap = px * 0.72 * 0.5;
    S.line(x, yy + cap, x + 150, yy + cap, 'ext');
    S.rect(x + 30, yy, 90, cap, 0, 'hug');
    S.text(x, yy + cap - 2, code, 'tblc', 'start');
    S.text(x + 156, yy + cap - 1, `${px}`, 'tblv', 'start');
    yy += cap + 10;
  }
  S.title(x + 90, yy + 16, 'TYPE SCALE · CAP HEIGHT', 'SCALE 0.5:1 · DESKTOP');
}

function buildSheet(cfg) {
  const S = makeSheet(cfg.key);
  const data = M.screens[cfg.measure];
  const P = data.phone, T = data.tablet, D = data.desktop;
  S.g('frame');
  S.rect(10, 10, 1680, 1040, 14, 'frame');
  S.g('notes');
  S.notes(30, 44, cfg.notes);
  // plan views
  const views = [['phone', P, 360, 0.48], ['tablet', T, 612, 0.37], ['desktop', D, 966, 0.29]];
  for (const [vp, d, ox, sc] of views) planView(S, d, ox, 92, sc, vp, cfg);
  // note numbers on the drawing, anchored to measured features of a plan view
  for (const [num, vp, what] of cfg.marks ?? []) {
    const v = views.find((w) => w[0] === vp);
    const [, d, ox, sc] = v;
    const at = (x, y) => [ox + x * sc, 92 + y * sc];
    let pt;
    if (what === 'nav') pt = at(d.nav.x + d.nav.w - 10, d.nav.y + 12);
    else if (what === 'topbar') pt = at(d.topbar.x + d.topbar.w - 12, d.topbar.y + 14);
    else if (what === 'gap') { const b = d.blocks.filter((q) => q.depth === 1)[1] ?? d.blocks[0]; pt = at(b.x + b.w - 14, b.y - 6); }
    else if (what === 'detail') pt = at(d.detail.x + d.detail.w - 14, d.detail.y + 14);
    else if (what === 'panel') { const b = d.blocks.find((q) => /\.lg\b/.test(q.name) && q.y < d.viewport[1] - 30) ?? d.blocks[1]; pt = at(b.x + b.w - 14, b.y + 14); }
    else pt = at(d.main.x + d.main.w - 12, d.main.y + 14);
    S.g('notes');
    S.nb(pt[0], pt[1], num);
  }
  // exploded
  exploded(S, 26, 400, cfg.layers ?? DEFAULT_LAYERS);
  // details
  const dets = cfg.details.map((d) => ({ ...d, el: d.el ? d.el(data, M) : data[d.vp].detail }));
  const zone = { x: 380, y: 668, w: 560, h: 300 };
  const each = (zone.w - (dets.length - 1) * 40) / dets.length;
  dets.forEach((d, i) => {
    if (!d.el) return;
    detailView(S, d.el, { x: zone.x + i * (each + 40), y: zone.y, w: each, h: zone.h - 20 }, d.label, d.opts);
  });
  // nested corner + radii
  if (cfg.nest) nestedCorner(S, 1000, 700, cfg.nest);
  radiusDetails(S, 975, 905, cfg.radii);
  // envelope + type
  // shadow: null = the screen has no shadow (flat surfaces): say so instead of drawing an envelope.
  if (cfg.shadow === null) S.title(1135, 560, 'ENVELOPE · NONE', 'FLAT SURFACES · NO SHADOW');
  else envelope(S, 1050, 470, cfg.shadow ?? TOKENS.shadow2, cfg.shadowCode ?? 'SHADOW-2');
  typeStrip(S, 1232, 720, [['T1', 60], ['T2', 24], ['T3', 19], ['T4', 16], ['T5', 12]]);
  // tables
  S.g('tables');
  let ty = 30;
  for (const [title, rows] of cfg.tables(data, M)) ty = S.table(1442, ty, title, rows);
  return S.out.join('\n');
}

const DEFAULT_LAYERS = [
  { name: 'CANVAS', cls: 'inset', r: 0 },
  { name: 'SHELL · NAV', cls: 'phantom', r: 0, kids: [[8, 8, 30, 124, 10, 'hug']] },
  { name: 'GLASS · R1', cls: 'obj2', r: 18 },
  { name: 'SLOTS', cls: 'phantom', r: 18, kids: [[14, 14, 120, 14], [14, 36, 172, 40], [14, 84, 172, 20]] },
  { name: 'CONTROLS', cls: 'phantom', r: 18, kids: [[14, 112, 84, 20, 8, 'hug'], [104, 112, 84, 20, 8, 'hug']] },
];

function page(cfg, svg) {
  const keyVars = cfg.keyVars.map(([c, t]) => `<div class="kv"><b>${c}</b> · ${t}</div>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${cfg.dwg} · ${cfg.title}</title>
<style>
:root{color-scheme:light}
body{margin:0;background:#fff;color:#111;font-family:Arimo,Helvetica,Arial,sans-serif;padding:24px}
.tb{border:1.2px solid #111;border-radius:16px;overflow:hidden;max-width:1700px}
.tb .row{display:grid;border-bottom:.8px solid #111}
.tb .row:last-child{border-bottom:0}
.tb .r1{grid-template-columns:2.4fr repeat(6,1fr)}
.tb .cell{padding:8px 12px;border-right:.8px solid #111}
.tb .cell:last-child{border-right:0}
.tb label{display:block;font-size:9.5px;letter-spacing:.12em;color:#5c5c5c;text-transform:uppercase}
.tb .v{font-size:12px;text-transform:uppercase;letter-spacing:.06em}
.tb h1{margin:0;font-weight:300;font-size:26px;letter-spacing:.18em;text-transform:uppercase}
.tb .scope{font-size:11px;color:#5c5c5c;margin-top:2px}
.tb .notes{padding:10px 12px;columns:2;column-gap:40px;font-size:10.5px;line-height:1.55}
.tb .notes h2{column-span:all;font-size:10px;letter-spacing:.14em;margin:0 0 6px;font-weight:700}
.tb .notes p{margin:0 0 3px;break-inside:avoid}
.tb .kvs{display:flex;flex-wrap:wrap;gap:0;font-size:10.5px}
.tb .kv{padding:8px 12px;border-right:.8px solid #111;flex:1 1 0;white-space:nowrap}
.tb .kv:last-child{border-right:0}
.frame{overflow-x:auto;margin-top:16px;max-width:1700px}
.frame svg{width:100%;min-width:1100px;display:block}
.foot{display:flex;justify-content:space-between;font-size:10px;letter-spacing:.12em;max-width:1700px;margin-top:6px;text-transform:uppercase}
${SHEET_CSS}
</style></head><body>
<header class="tb">
  <div class="row r1">
    <div class="cell"><h1>${cfg.title}</h1><div class="scope">${cfg.scope}</div></div>
    <div class="cell"><label>Dwg no.</label><div class="v">${cfg.dwg}</div></div>
    <div class="cell"><label>Rev</label><div class="v">B</div></div>
    <div class="cell"><label>Sheets</label><div class="v">1 of 1</div></div>
    <div class="cell"><label>Units</label><div class="v">CSS px</div></div>
    <div class="cell"><label>Scale</label><div class="v">As noted</div></div>
    <div class="cell"><label>Source</label><div class="v">apps/web · measured ${DATE}</div></div>
  </div>
  <div class="row"><div class="notes">
    <h2>NOTES: (UNLESS OTHERWISE SPECIFIED)</h2>
    <p>1. Do not scale the drawing. Values come from the rendered app (Chromium, 390×844, 834×1112, 1440×900) and from tokens.css.</p>
    <p>2. Units are CSS px at 100 % text size. Text scale 115 % and 130 % grow every rem value in step.</p>
    <p>3. Slots are placeholders: no real copy is drawn. Slot names describe roles only.</p>
    <p>4. Every dimension is a code. Tables give code, variable and value; derived values show the formula.</p>
    <p>5. HUG = sized by content. FLEX = takes the remaining space. FILL = parent width.</p>
    <p>6. [TBD] = not defined in the source yet. Grayscale only: the drawing carries no colour.</p>
    <p>7. Suffix p / t / d = phone (under 768), tablet (768 to 1179), desktop (1180 and up).</p>
    <p>8. Rev B: drawn after the alignment fixes listed in the sheet notes (FIXED). RECORDED = kept on purpose, with the reason.</p>
  </div></div>
  <div class="row"><div class="kvs">${keyVars}</div></div>
</header>
<div class="frame">
<svg class="dw" viewBox="0 0 1700 1060" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${cfg.title} dimensional drawing">
<rect x="0" y="0" width="1700" height="1060" fill="#fff"/>
${svg}
</svg>
</div>
<div class="foot"><span>${DATE} | UI SCREEN REFERENCE</span><span>${cfg.title}, ARCHITECTURE | ${cfg.dwg.slice(-3)}</span></div>
</body></html>
`;
}

const index = [];
for (const cfg of SHEETS) {
  const svg = buildSheet(cfg);
  const file = `${cfg.dwg.slice(-3)}-${cfg.key}.html`;
  writeFileSync(join(ROOT, 'sheets', file), page(cfg, svg));
  index.push({ file, title: cfg.title, dwg: cfg.dwg });
}
writeFileSync(join(ROOT, 'sheets', 'index.json'), JSON.stringify(index, null, 1));
console.log(`wrote ${index.length} sheets`);
