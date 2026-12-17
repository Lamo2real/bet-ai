/**
 * Five original, generated backdrops. Each one is drawn once per viewport size
 * on a canvas (no animation, so the glass filters never re-run on their own).
 * They are deliberately detailed and high contrast in places: refraction needs
 * something to bend, flat colour shows nothing.
 *
 * All drawing is deterministic (seeded) so the backdrop does not jump between
 * reloads or resizes.
 */

export type PresetKey = 'STRIPES' | 'CITY' | 'SILK' | 'EMBER' | 'CODE';

export interface PresetMeta {
  key: PresetKey;
  name: string;
  description: string;
  /** Fallback colour while drawing. */
  base: string;
}

export const PRESETS: Record<PresetKey, PresetMeta> = {
  STRIPES: { key: 'STRIPES', name: 'Night lines', description: 'Calm dark grey with faint lines, like a drafting table at night.', base: '#08090c' },
  CITY: { key: 'CITY', name: 'City at night', description: 'A skyline with lit windows and traffic.', base: '#04060d' },
  SILK: { key: 'SILK', name: 'Silk', description: 'Soft folds of dark coloured fabric.', base: '#070614' },
  EMBER: { key: 'EMBER', name: 'Embers', description: 'Warm glowing sparks in the dark.', base: '#0a0606' },
  CODE: { key: 'CODE', name: 'Code', description: 'Dim lines of program code.', base: '#05070c' },
};

/** Small seeded PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Draw = (ctx: CanvasRenderingContext2D, w: number, h: number) => void;

/**
 * "Night lines", the calm default (key STRIPES, kept for the API and saved settings). A graphite field
 * with the same seeded diagonal beams at half their old strength and no colour cast, under a faint
 * drafting grid: a 1 px line every 40 px and a minor tick every 4 px along it, both at 3% white,
 * snapped to whole device pixels so they stay crisp at 1x and 2x. Text may sit straight on it.
 */
const drawStripes: Draw = (ctx, w, h) => {
  const rand = rng(7);
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#08090c');
  bg.addColorStop(0.45, '#101217');
  bg.addColorStop(1, '#050608');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const diag = Math.hypot(w, h);
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate(-Math.PI / 4.6);
  ctx.globalCompositeOperation = 'lighter';
  let x = -diag / 2;
  while (x < diag / 2) {
    const bandW = 14 + rand() * 70;
    const gap = 10 + rand() * 60;
    // Half the old beam strength (0.18 to 0.73 before).
    const intensity = (0.18 + rand() * 0.55) / 2;
    const g = ctx.createLinearGradient(x, 0, x + bandW, 0);
    const hue = 214 + rand() * 18;
    const light = 58 + rand() * 18;
    g.addColorStop(0, `hsla(${hue}, 8%, 55%, 0)`);
    g.addColorStop(0.5, `hsla(${hue}, 8%, ${light}%, ${intensity})`);
    g.addColorStop(1, `hsla(${hue}, 8%, 55%, 0)`);
    ctx.fillStyle = g;
    ctx.fillRect(x, -diag / 2, bandW, diag);
    // thin bright core on some beams
    if (rand() > 0.6) {
      ctx.fillStyle = `hsla(${hue - 6}, 6%, 82%, ${(0.25 + rand() * 0.35) / 2})`;
      ctx.fillRect(x + bandW / 2 - 1, -diag / 2, 2, diag);
    }
    x += bandW + gap;
  }
  ctx.restore();

  // Fade the beams towards the bottom so plain graphite holds the lower screen.
  const fade = ctx.createLinearGradient(0, 0, 0, h);
  fade.addColorStop(0, 'rgba(5,6,8,0.3)');
  fade.addColorStop(0.55, 'rgba(5,6,8,0)');
  fade.addColorStop(1, 'rgba(5,6,8,0.85)');
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, w, h);

  drawTickGrid(ctx, w, h);
};

/** Grid pitch and minor tick spacing, in CSS px (the 4 px grid and 10 steps of it). */
export const TICK_GRID = { major: 40, minor: 4, tick: 4, alpha: 0.03 } as const;

/**
 * The drafting grid of the default backdrop: 1 device px lines every 40 px, and along each horizontal
 * line a 4 px tick every 4 px. Positions are rounded to whole device pixels (the canvas transform
 * carries the device pixel ratio), so lines never blur across two pixels.
 */
export function drawTickGrid(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const dpr = typeof ctx.getTransform === 'function' ? ctx.getTransform().a || 1 : 1;
  const px = 1 / dpr;
  const snap = (v: number) => Math.round(v * dpr) / dpr;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = `rgba(255,255,255,${TICK_GRID.alpha})`;
  for (let gx = TICK_GRID.major; gx < w; gx += TICK_GRID.major) ctx.fillRect(snap(gx), 0, px, h);
  for (let gy = TICK_GRID.major; gy < h; gy += TICK_GRID.major) {
    const y = snap(gy);
    ctx.fillRect(0, y, w, px);
    for (let tx = 0; tx < w; tx += TICK_GRID.minor) {
      if (tx % TICK_GRID.major === 0) continue;
      ctx.fillRect(snap(tx), y - TICK_GRID.tick, px, TICK_GRID.tick);
    }
  }
  ctx.restore();
}

const drawCity: Draw = (ctx, w, h) => {
  const rand = rng(42);
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#02030a');
  sky.addColorStop(0.55, '#0a0f24');
  sky.addColorStop(0.72, '#1a1630');
  sky.addColorStop(1, '#030409');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  const horizon = h * 0.72;
  const unit = Math.max(4, Math.min(w, h) / 160);
  const windowColors = ['#ffd27a', '#ffe7b0', '#f6c25b', '#cfe3ff', '#9fd0ff', '#ffb36b'];

  const drawLayer = (depth: number, litChance: number, alpha: number) => {
    let x = -unit * 4;
    while (x < w) {
      const bw = unit * (6 + Math.floor(rand() * 14)) * (1 + depth * 0.3);
      const bh = h * (0.12 + rand() * (0.45 - depth * 0.12)) * (1 + depth * 0.25);
      const top = horizon - bh;
      ctx.fillStyle = `rgba(${6 + depth * 4}, ${8 + depth * 5}, ${18 + depth * 8}, 1)`;
      ctx.fillRect(x, top, bw, bh);
      // roof details
      if (rand() > 0.7) ctx.fillRect(x + bw * 0.4, top - unit * 3, unit, unit * 3);
      // windows
      const cw = unit * (1 + depth * 0.4);
      const gx = cw * 1.9;
      const gy = cw * 2.2;
      for (let wy = top + gy; wy < horizon - gy; wy += gy) {
        for (let wx = x + cw; wx < x + bw - cw; wx += gx) {
          if (rand() < litChance) {
            const c = windowColors[Math.floor(rand() * windowColors.length)] ?? '#ffd27a';
            ctx.globalAlpha = alpha * (0.45 + rand() * 0.55);
            ctx.fillStyle = c;
            ctx.fillRect(wx, wy, cw, cw * 1.3);
            ctx.globalAlpha = 1;
          }
        }
      }
      x += bw + unit * (rand() * 2);
    }
  };
  drawLayer(0, 0.18, 0.55);
  drawLayer(1, 0.26, 0.8);
  drawLayer(2, 0.3, 1);

  // Road
  ctx.fillStyle = '#020306';
  ctx.fillRect(0, horizon, w, h - horizon);

  // Car light trails: red tail lights one way, white head lights the other.
  ctx.globalCompositeOperation = 'lighter';
  const lanes = [horizon + unit * 3, horizon + unit * 6, horizon + unit * 10, horizon + unit * 14];
  lanes.forEach((ly, li) => {
    const count = 6 + Math.floor(rand() * 6);
    for (let i = 0; i < count; i++) {
      const sx = rand() * w;
      const len = unit * (10 + rand() * 50);
      const red = li % 2 === 0;
      const g = ctx.createLinearGradient(sx, 0, sx + len, 0);
      const c = red ? '255,48,60' : '255,246,226';
      g.addColorStop(0, `rgba(${c},0)`);
      g.addColorStop(red ? 0.85 : 0.15, `rgba(${c},0.95)`);
      g.addColorStop(1, `rgba(${c},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(sx, ly, len, Math.max(1.5, unit * 0.5));
      ctx.shadowBlur = 0;
      // halo
      const halo = ctx.createRadialGradient(sx + (red ? len : 0), ly, 0, sx + (red ? len : 0), ly, unit * 3);
      halo.addColorStop(0, `rgba(${c},0.5)`);
      halo.addColorStop(1, `rgba(${c},0)`);
      ctx.fillStyle = halo;
      ctx.fillRect(sx + (red ? len : 0) - unit * 3, ly - unit * 3, unit * 6, unit * 6);
    }
  });

  // Reflections of the skyline on wet road: faint dashed horizontal streaks.
  for (let y = horizon + unit * 18; y < h; y += unit * 3.2) {
    for (let x = 0; x < w; x += unit * (4 + rand() * 10)) {
      if (rand() > 0.55) continue;
      const c = windowColors[Math.floor(rand() * windowColors.length)] ?? '#ffd27a';
      ctx.globalAlpha = 0.05 + rand() * 0.12;
      ctx.fillStyle = c;
      ctx.fillRect(x, y, unit * (2 + rand() * 6), Math.max(1, unit * 0.35));
    }
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';

  // Haze above the horizon
  const haze = ctx.createLinearGradient(0, horizon - h * 0.2, 0, horizon);
  haze.addColorStop(0, 'rgba(120,80,160,0)');
  haze.addColorStop(1, 'rgba(120,80,160,0.12)');
  ctx.fillStyle = haze;
  ctx.fillRect(0, horizon - h * 0.2, w, h * 0.2);
};

const drawSilk: Draw = (ctx, w, h) => {
  const rand = rng(11);
  ctx.fillStyle = '#05040f';
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'lighter';
  const palette = [
    [32, 64, 200],
    [88, 40, 190],
    [20, 120, 220],
    [255, 90, 31],
    [150, 40, 160],
  ];
  const folds = 26;
  for (let i = 0; i < folds; i++) {
    const col = palette[i % palette.length] ?? [32, 64, 200];
    const amp = h * (0.05 + rand() * 0.16);
    const freq = (0.6 + rand() * 1.6) / w;
    const phase = rand() * Math.PI * 2;
    const yBase = h * (-0.1 + (i / folds) * 1.2);
    const thick = h * (0.04 + rand() * 0.1);
    const tilt = (rand() - 0.5) * h * 0.5;
    ctx.beginPath();
    const steps = 48;
    for (let s = 0; s <= steps; s++) {
      const x = (s / steps) * w;
      const y = yBase + Math.sin(x * freq * Math.PI * 2 + phase) * amp + (x / w) * tilt;
      if (s === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    for (let s = steps; s >= 0; s--) {
      const x = (s / steps) * w;
      const y = yBase + thick + Math.sin(x * freq * Math.PI * 2 + phase + 0.6) * amp * 0.92 + (x / w) * tilt;
      ctx.lineTo(x, y);
    }
    ctx.closePath();
    const g = ctx.createLinearGradient(0, yBase - amp, 0, yBase + thick + amp);
    const a = col === palette[3] ? 0.12 : 0.3;
    g.addColorStop(0, `rgba(${col.join(',')},0)`);
    g.addColorStop(0.35, `rgba(${col.join(',')},${a})`);
    g.addColorStop(0.5, `rgba(255,255,255,${a * 0.6})`);
    g.addColorStop(0.65, `rgba(${col.join(',')},${a})`);
    g.addColorStop(1, `rgba(${col.join(',')},0)`);
    ctx.fillStyle = g;
    ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
  const vignette = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.2, w / 2, h / 2, Math.max(w, h) * 0.75);
  vignette.addColorStop(0, 'rgba(3,3,10,0)');
  vignette.addColorStop(1, 'rgba(3,3,10,0.7)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, w, h);
};

const drawEmber: Draw = (ctx, w, h) => {
  const rand = rng(99);
  const bg = ctx.createLinearGradient(0, h, w * 0.3, 0);
  bg.addColorStop(0, '#2a0b02');
  bg.addColorStop(0.4, '#0d0507');
  bg.addColorStop(1, '#04050c');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  ctx.globalCompositeOperation = 'lighter';
  const area = w * h;
  const count = Math.min(900, Math.round(area / 2600));
  const unit = Math.min(w, h) / 900;
  for (let i = 0; i < count; i++) {
    // more sparks near the bottom, rising
    const y = h * Math.pow(rand(), 0.6);
    const x = rand() * w;
    const big = rand() > 0.94;
    const r = (big ? 18 + rand() * 46 : 1 + rand() * 4.5) * Math.max(0.8, unit * 1.4);
    const hue = 14 + rand() * 26;
    const a = big ? 0.06 + rand() * 0.1 : 0.35 + rand() * 0.6;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r * (big ? 1 : 3));
    g.addColorStop(0, `hsla(${hue}, 100%, ${big ? 60 : 72}%, ${a})`);
    g.addColorStop(big ? 0.7 : 0.3, `hsla(${hue}, 100%, 50%, ${a * 0.35})`);
    g.addColorStop(1, `hsla(${hue}, 100%, 45%, 0)`);
    ctx.fillStyle = g;
    ctx.fillRect(x - r * 3, y - r * 3, r * 6, r * 6);
    // short upward streak for some sparks
    if (!big && rand() > 0.82) {
      const len = r * (6 + rand() * 14);
      const sg = ctx.createLinearGradient(x, y, x, y - len);
      sg.addColorStop(0, `hsla(${hue}, 100%, 70%, ${a * 0.6})`);
      sg.addColorStop(1, `hsla(${hue}, 100%, 60%, 0)`);
      ctx.fillStyle = sg;
      ctx.fillRect(x - 0.75, y - len, 1.5, len);
    }
  }
  ctx.globalCompositeOperation = 'source-over';
  const glow = ctx.createRadialGradient(w * 0.3, h * 1.05, 0, w * 0.3, h * 1.05, Math.max(w, h) * 0.7);
  glow.addColorStop(0, 'rgba(255,90,31,0.35)');
  glow.addColorStop(1, 'rgba(255,90,31,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);
};

/** Original snippet in the spirit of the app. Tokens: [text, colour]. */
const CODE_LINES: Array<Array<[string, string]>> = [
  [['// estimate first, decide later', 'c']],
  [['import', 'k'], [' { Decimal } ', 'p'], ['from', 'k'], [" 'decimal.js'", 's'], [';', 'p']],
  [],
  [['export function', 'k'], [' expectedValue', 'f'], ['(p: ', 'p'], ['string', 't'], [', odds: ', 'p'], ['string', 't'], [') {', 'p']],
  [['  const', 'k'], [' chance = ', 'p'], ['new', 'k'], [' Decimal', 'f'], ['(p);', 'p']],
  [['  return', 'k'], [' chance.', 'p'], ['times', 'f'], ['(odds).', 'p'], ['minus', 'f'], ['(', 'p'], ['1', 'n'], [');', 'p']],
  [['}', 'p']],
  [],
  [['const', 'k'], [' pick = {', 'p']],
  [['  player: ', 'p'], ["'R. Calloway'", 's'], [',', 'p'], ['  // fictional', 'c']],
  [['  club: ', 'p'], ["'Northbridge FC'", 's'], [',', 'p']],
  [['  market: ', 'p'], ["'shots on target'", 's'], [', line: ', 'p'], ['0.5', 'n'], [',', 'p']],
  [['  role: ', 'p'], ["'centre-back to striker'", 's'], [',', 'p']],
  [['  odds: ', 'p'], ["'3.40'", 's'], [', estimate: ', 'p'], ["'0.38'", 's'], [',', 'p']],
  [['};', 'p']],
  [],
  [['if', 'k'], [' (settings.globalStop) ', 'p'], ['return', 'k'], [' hold', 'f'], ['(pick);', 'p']],
  [['await', 'k'], [' inbox.', 'p'], ['add', 'f'], ['(pick, { mode: ', 'p'], ["'PAPER'", 's'], [' });', 'p']],
  [],
  [['.card', 'f'], [' { ', 'p'], ['radius', 't'], [': ', 'p'], ['28px', 'n'], ['; ', 'p'], ['lens', 't'], [': ', 'p'], ['rim', 's'], [' }', 'p']],
  [['.title', 'f'], [' { ', 'p'], ['font', 't'], [': ', 'p'], ['820 44px/1', 'n'], [' Geist; }', 'p']],
];

const CODE_COLORS: Record<string, string> = {
  c: '#5c6782',
  k: '#ff7a8a',
  p: '#cdd5e6',
  s: '#9be38f',
  f: '#7fb6ff',
  t: '#ffb86b',
  n: '#c89bff',
};

const drawCode: Draw = (ctx, w, h) => {
  ctx.fillStyle = '#05070c';
  ctx.fillRect(0, 0, w, h);
  const size = Math.max(13, Math.min(20, w / 64));
  const lineH = size * 1.75;
  // Geist, the app's one UI face. Each token advances by its measured width, so proportional letters stay even.
  ctx.font = `500 ${size}px 'Geist Variable', 'Geist', ui-sans-serif, sans-serif`;
  ctx.textBaseline = 'middle';
  const gutter = size * 3.2;
  const total = Math.ceil(h / lineH) + 1;
  for (let i = 0; i < total; i++) {
    const y = i * lineH + lineH / 2;
    const n = (i % CODE_LINES.length) + 1;
    ctx.fillStyle = '#2c344a';
    ctx.textAlign = 'right';
    ctx.fillText(String(i + 1), gutter - size, y);
    ctx.textAlign = 'left';
    const line = CODE_LINES[n - 1] ?? [];
    let x = gutter;
    for (const [text, kind] of line) {
      ctx.fillStyle = CODE_COLORS[kind] ?? '#cdd5e6';
      ctx.fillText(text, x, y);
      x += ctx.measureText(text).width;
    }
  }
  // gutter line
  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  ctx.fillRect(gutter - size * 0.5, 0, 1, h);
  // dim the whole thing so it stays a backdrop, keep a soft spotlight
  const dim = ctx.createRadialGradient(w * 0.6, h * 0.45, 0, w * 0.6, h * 0.45, Math.max(w, h) * 0.8);
  dim.addColorStop(0, 'rgba(5,7,12,0.1)');
  dim.addColorStop(1, 'rgba(5,7,12,0.6)');
  ctx.fillStyle = dim;
  ctx.fillRect(0, 0, w, h);
};

export const DRAWERS: Record<PresetKey, Draw> = {
  STRIPES: drawStripes,
  CITY: drawCity,
  SILK: drawSilk,
  EMBER: drawEmber,
  CODE: drawCode,
};
