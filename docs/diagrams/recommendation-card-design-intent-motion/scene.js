const { seg, lerp, eo, eio, clamp01 } = kit;
const DW_NS = 'http://www.w3.org/2000/svg';
/* camera keys in scene time (film time = scene time x 0.85) */
const DW_CAM = [
  { t: 0, cx: 1145, cy: 192, z: 3.0 }, { t: 2.3, cx: 1147, cy: 196, z: 2.85 },
  { t: 4.2, cx: 1150, cy: 425, z: 1.38 }, { t: 5.3, cx: 1150, cy: 427, z: 1.36 },
  { t: 7.2, cx: 470, cy: 800, z: 1.62 }, { t: 7.8, cx: 472, cy: 801, z: 1.6 },
  { t: 9.2, cx: 950, cy: 530, z: 0.998 }, { t: 13, cx: 950, cy: 530, z: 0.988 }];
kit.scene('drawing', {
  init(kit) {
    kit.css('.dw-svg .dt{font-size:11px;fill:var(--main);paint-order:stroke;stroke:var(--ground);stroke-width:4px;stroke-linejoin:round}' +
      '.dw-svg .dts{font-size:9.5px;fill:color-mix(in srgb,var(--second) 75%,var(--ground));letter-spacing:.06em;paint-order:stroke;stroke:var(--ground);stroke-width:3px}' +
      '.dw-svg .sl{font-size:9px;fill:color-mix(in srgb,var(--second) 75%,var(--ground));letter-spacing:.08em}' +
      '.dw-svg .nt{font-size:11.5px;fill:var(--main);letter-spacing:.06em}.dw-svg .nth{font-size:13px;font-weight:700;fill:var(--main);letter-spacing:.06em}' +
      '.dw-svg .vt{font-size:12px;fill:var(--main);letter-spacing:.1em}.dw-svg .nbt{font-size:9.5px;fill:var(--main)}' +
      '.dw-svg .th{font-size:10.5px;fill:var(--main);letter-spacing:.05em}.dw-svg .tc{font-size:10.5px;fill:var(--main);text-transform:none}');
    const root = kit.h('<div class="ground"><div class="dw-cam"></div></div>');
    kit.stage.append(root);
    const camEl = root.querySelector('.dw-cam');
    this.cam = camEl.style;
    const svg = document.createElementNS(DW_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 1900 1060'); svg.setAttribute('width', '1900'); svg.setAttribute('height', '1060'); svg.setAttribute('class', 'dw-svg');
    camEl.appendChild(svg);
    const REG = this.reg = []; let sv = svg, CUR = { a: 0, s: 0, d: .6, i: 0 }, noreg = 0;
    const at = (a, s, d) => { CUR = { a: a, s: s || 0, d: d || .6, i: 0 }; };
    const kind = (e, t) => { if (t === 'text') return 'f'; const c = ' ' + (e.getAttribute('class') || '') + ' ';
      if (/ (slot|ph|cl|env|hs) /.test(c) || (e.getAttribute('fill') || '').indexOf('url') === 0) return 'f'; return 'd'; };
    function mk(t, a, p) { const e = document.createElementNS(DW_NS, t); for (const k in a) if (a[k] != null) e.setAttribute(k, a[k]); (p || sv).appendChild(e);
      if (!noreg && t !== 'g') { const s = CUR.a + CUR.i * CUR.s; CUR.i++; const k = kind(e, t); if (k === 'd') e.setAttribute('pathLength', '1'); e.style.opacity = 0; REG.push({ e: e, a: s, b: s + CUR.d, k: k, last: -1 }); }
      return e; }
    function tx(x, y, s, c, a, p) { const t = mk('text', Object.assign({ x: x, y: y, class: c || 'dt' }, a || {}), p); t.textContent = s; return t; }
    noreg = 1; const d = mk('defs', {}); const m = mk('marker', { id: 'dwar', viewBox: '0 0 10 10', refX: 10, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse', markerUnits: 'userSpaceOnUse' }, d);
    mk('path', { d: 'M0,1.7 L10,5 L0,8.3 z', class: 'arrow' }, m);
    const pt = mk('pattern', { id: 'dwhat', width: 5, height: 5, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, d); mk('line', { x1: 0, y1: 0, x2: 0, y2: 5, class: 'hl' }, pt); noreg = 0;
    const A = 'url(#dwar)', HAT = 'url(#dwhat)';
    function dimH(x1, x2, y, e1, e2, l, o) { o = o || {}; [[x1, e1], [x2, e2]].forEach(([x, e]) => { if (e == null) return; const s = Math.sign(y - e) || 1; mk('line', { x1: x, y1: e + s * 3, x2: x, y2: y + s * 5, class: 'ext' }); });
      if (x2 - x1 >= 28) mk('line', { x1: x1, y1: y, x2: x2, y2: y, class: 'dl', 'marker-start': A, 'marker-end': A }); else { mk('line', { x1: x1 - 13, y1: y, x2: x1, y2: y, class: 'dl', 'marker-end': A }); mk('line', { x1: x2 + 13, y1: y, x2: x2, y2: y, class: 'dl', 'marker-end': A }); }
      tx((x1 + x2) / 2 + (o.dx || 0), (o.below ? y + 13 : y - 4) + (o.dy || 0), l, o.c || 'dt', { 'text-anchor': 'middle' }); }
    function dimV(y1, y2, x, e1, e2, l, o) { o = o || {}; [[y1, e1], [y2, e2]].forEach(([y, e]) => { if (e == null) return; const s = Math.sign(x - e) || 1; mk('line', { x1: e + s * 3, y1: y, x2: x + s * 5, y2: y, class: 'ext' }); });
      if (y2 - y1 >= 28) mk('line', { x1: x, y1: y1, x2: x, y2: y2, class: 'dl', 'marker-start': A, 'marker-end': A }); else { mk('line', { x1: x, y1: y1 - 13, x2: x, y2: y1, class: 'dl', 'marker-end': A }); mk('line', { x1: x, y1: y2 + 13, x2: x, y2: y2, class: 'dl', 'marker-end': A }); }
      const c = (y1 + y2) / 2; if (o.side) { const r = o.side === 'r'; tx(r ? x + 6 : x - 6, c + 4, l, o.c || 'dt', { 'text-anchor': r ? 'start' : 'end' }); } else tx(x - 5, c, l, o.c || 'dt', { 'text-anchor': 'middle', transform: 'rotate(-90 ' + (x - 5) + ' ' + c + ')' }); }
    function callout(px, py, ex, ey, l, dir, c) { const s = dir || (ex >= px ? 1 : -1); mk('circle', { cx: px, cy: py, r: 1.8, class: 'dot' }); mk('polyline', { points: px + ',' + py + ' ' + ex + ',' + ey + ' ' + (ex + s * 10) + ',' + ey, class: 'lead' }); tx(ex + s * 14, ey + 4, l, c || 'dt', { 'text-anchor': s > 0 ? 'start' : 'end' }); }
    function rad(cx, cy, r, c, l, L) { const sx = c.indexOf('l') > -1 ? -1 : 1, sy = c.indexOf('t') > -1 ? -1 : 1; const ox = cx - sx * r, oy = cy - sy * r; callout(ox + sx * r * Math.SQRT1_2, oy + sy * r * Math.SQRT1_2, ox + sx * r * Math.SQRT1_2 + sx * L, oy + sy * r * Math.SQRT1_2 + sy * L, l, sx); }
    function nb(x, y, n) { mk('rect', { x: x - 6, y: y - 6, width: 12, height: 12, class: 'nb' }); tx(x, y + 3.5, String(n), 'nbt', { 'text-anchor': 'middle' }); }
    function rr(x, y, w, h, r, c, p) { return mk('rect', { x: x, y: y, width: w, height: h, rx: r, class: c }, p); }
    function slotLabel(x, y, w, h, l, al, p) { tx(al === 'l' ? x + 6 : x + w / 2, y + h / 2 + 3.2, l, 'sl', { 'text-anchor': al === 'l' ? 'start' : 'middle' }, p); }
    function title(x, y, t, s) { tx(x, y, t, 'vt', { 'text-anchor': 'middle' }); if (s) tx(x, y + 14, s, 'dts', { 'text-anchor': 'middle' }); }
    function xbox(x, y, w, h, p) { mk('rect', { x: x, y: y, width: w, height: h, class: 'thin' }, p); mk('path', { d: 'M' + x + ',' + y + ' l' + w + ',' + h + ' M' + (x + w) + ',' + y + ' l' + (-w) + ',' + h, class: 'thin' }, p); }
    function detailRef(cx, cy, r, lbl, lx, ly) { mk('circle', { cx: cx, cy: cy, r: r, class: 'ph' }); const a = Math.atan2(ly - cy, lx - cx); mk('line', { x1: cx + r * Math.cos(a), y1: cy + r * Math.sin(a), x2: lx, y2: ly, class: 'lead' }); tx(lx + (lx < cx ? -4 : 4), ly + 4, lbl, 'dts', { 'text-anchor': lx < cx ? 'end' : 'start' }); }
    function table(x, y, ttl, rows) { const ws = [40, 88, 96], rh = 17; tx(x, y - 8, ttl, 'vt'); [['Code', 'Variable', 'Value']].concat(rows).forEach((r, i) => { let c2 = x; r.forEach((c, j) => { mk('rect', { x: c2, y: y + i * rh, width: ws[j], height: rh, class: 'thin' }); tx(c2 + (j ? ws[j] / 2 : 6), y + i * rh + 12, c, i ? 'tc' : 'th', { 'text-anchor': j ? 'middle' : 'start' }); c2 += ws[j]; }); }); return y + (rows.length + 1) * rh + 36; }
    function notes(list) { tx(50, 58, 'Notes:', 'nth'); tx(112, 58, '(unless otherwise specified)', 'nt'); list.forEach(([n, t], i) => { const y = 88 + i * 24; if (n) { nb(56, y - 4, n); tx(72, y, t, 'nt'); } else tx(50, y, t, 'nt'); }); }
    const chevron = (x, y, p) => mk('path', { d: 'M' + x + ',' + (y - 4) + ' l4,4 l-4,4', class: 'thin' }, p);

    const W = 600, H = 646, MET = [201, 225];
    /* ---------- plan view (camera opens on the header row: eyebrow + kickoff chip) ---------- */
    const k = .85, PX = 890, PY = 140, X = v => PX + v * k, Y = v => PY + v * k;
    const r = (x, y, w, h, rx, c, l, al) => { rr(X(x), Y(y), w * k, h * k, rx * k, c); if (l) slotLabel(X(x), Y(y), w * k, h * k, l, al); };
    at(-0.95, 0, 2.4); { const x0 = X(0), y0 = Y(0), w = W * k, h = H * k, q = 24 * k; mk('path', { d: 'M' + x0 + ',' + (y0 + h * .3) + ' V' + (y0 + q) + ' A' + q + ',' + q + ' 0 0 1 ' + (x0 + q) + ',' + y0 + ' H' + (x0 + w - q) + ' A' + q + ',' + q + ' 0 0 1 ' + (x0 + w) + ',' + (y0 + q) + ' V' + (y0 + h - q) + ' A' + q + ',' + q + ' 0 0 1 ' + (x0 + w - q) + ',' + (y0 + h) + ' H' + (x0 + q) + ' A' + q + ',' + q + ' 0 0 1 ' + x0 + ',' + (y0 + h - q) + ' Z', class: 'obj' }); }
    at(-0.3, .15, .6); r(21, 25, 430, 16, 2, 'slot', 'Eyebrow slot · flex', 'l');
    at(0.25, .2, .75); r(459, 21, 120, 24, 12, 'hug', 'Trail · hug');
    at(0.8, .08, .5); [33].forEach(y => { mk('line', { x1: X(-16), y1: Y(y), x2: X(8), y2: Y(y), class: 'cl' }); mk('line', { x1: X(592), y1: Y(y), x2: X(616), y2: Y(y), class: 'cl' }); });
    at(0.95, .1, .4); nb(X(455), Y(10), 1);
    at(1.1, .1, .55); xbox(X(21), Y(57), 40 * k, 40 * k); mk('circle', { cx: X(41), cy: Y(77), r: 20 * k, class: 'ph' });
    at(1.35, .08, .5); r(73, 59, 402, 20, 2, 'slot', 'Title slot · flex', 'l'); r(73, 83, 402, 14, 2, 'slot', 'Subtitle slot · flex', 'l'); r(483, 65, 96, 24, 12, 'hug', 'Trail · hug');
    const ty = Y(-30);
    at(1.6, .05, .45); dimH(X(1), X(21), ty, Y(0), Y(57), 'S1', { dx: -9 }); dimH(X(21), X(61), ty, null, Y(57), 'Z1'); dimH(X(61), X(73), ty, null, Y(59), 'S5', { dx: 9 }); dimH(X(73), X(475), ty, null, Y(59), 'FLEX', { c: 'dts' }); dimH(X(475), X(483), ty, null, Y(65), 'S4', { dx: -8 }); dimH(X(483), X(579), ty, null, Y(65), 'HUG', { c: 'dts' }); dimH(X(579), X(599), ty, null, Y(0), 'S1', { dx: 9 });
    const RCH = [[1, 21, 'S1'], [21, 45, 'H7'], [45, 57, 'S3'], [57, 97, 'Z1'], [97, 109, 'S3'], [109, 153, 'HUG'], [153, 165, 'S3'], [165, 189, 'HUG'], [189, 201, 'S3'], [201, 265, 'HUG'], [265, 277, 'S3'], [277, 329, 'HUG'], [329, 341, 'S3'], [341, 377, 'HUG'], [377, 389, 'S3'], [389, 565, '4·H4'], [565, 577, 'S3'], [577, 625, 'H3'], [625, 645, 'S1']];
    const rch = ([a, b, l]) => dimV(Y(a), Y(b), X(640), X(600), X(600), l, { side: 'r', c: l === 'HUG' ? 'dts' : 'dt' });
    at(1.95, .05, .45); RCH.slice(0, 5).forEach(rch);
    /* rest of the plan draws during the pull-back */
    at(2.4, 0, .6); mk('rect', { x: X(5), y: Y(5), width: 590 * k, height: 636 * k, rx: 19 * k, class: 'ph' });
    at(2.45, .06, .5); r(21, 109, 558, 44, 2, 'slot', 'Headline slot · fill · wraps'); r(21, 169, 410, 16, 2, 'slot', 'Label slot · flex', 'l'); r(439, 165, 140, 24, 2, 'hug', 'Value slot · hug');
    at(2.7, .04, .5); MET.forEach((y, i) => { r(21, y, 120, 16, 2, 'slot', 'Label · meter ' + (i ? 'B' : 'A'), 'l'); r(149, y + 4, 366, 8, 4, 'well'); r(149, y + 4, 200, 8, 4, 'hug'); r(523, y, 56, 16, 2, 'slot', 'Value'); }); r(21, 249, 200, 16, 2, 'slot', 'EV value slot', 'l');
    at(2.95, .05, .5); r(21, 277, 200, 14, 2, 'slot', 'Label slot', 'l'); r(21, 299, 558, 8, 4, 'well'); r(21, 299, 320, 8, 4, 'hug'); r(21, 315, 558, 14, 2, 'slot', 'Note slot · not a probability');
    at(3.15, .05, .5); r(21, 341, 558, 36, 2, 'slot', 'Meta slot · flex · wraps', 'l');
    at(3.3, .025, .45); [389, 433, 477, 521, 565].forEach(y => mk('line', { x1: X(21), y1: Y(y), x2: X(579), y2: Y(y), class: 'ph' }));
    for (let i = 0; i < 4; i++) { const y = 389 + 44 * i; r(21, y + 14, 520, 16, 2, 'slot', 'Label slot · flex · row ' + (i + 1), 'l'); r(551, y + 10, 28, 24, 2, 'slot'); chevron(X(563), Y(y + 22)); }
    at(3.55, .05, .55); [[21, 'solid', 'Action A'], [306, 'outl', 'Action B']].forEach(([x, c, l]) => { r(x, 577, 273, 48, 14, c); xbox(X(x + 76), Y(591), 20 * k, 20 * k); r(x + 104, 593, 90, 16, 2, 'slot', l); });
    mk('line', { x1: X(-16), y1: Y(601), x2: X(8), y2: Y(601), class: 'cl' }); mk('line', { x1: X(592), y1: Y(601), x2: X(616), y2: Y(601), class: 'cl' });
    at(3.7, .03, .4); dimH(X(0), X(600), Y(-62), Y(-34), Y(-34), 'W'); tx(X(300), Y(-80), 'W = 288 to 720 · REF 600', 'dts', { 'text-anchor': 'middle' });
    const by = Y(H + 30);
    at(3.85, .03, .4); dimH(X(1), X(21), by, Y(H), Y(625), 'S1', { below: true, dx: -8 }); dimH(X(21), X(294), by, null, Y(625), 'W2 · FILL', { below: true, c: 'dts' }); dimH(X(294), X(306), by, null, Y(625), 'S7', { below: true }); dimH(X(306), X(579), by, null, Y(625), 'W2 · FILL', { below: true, c: 'dts' }); dimH(X(579), X(599), by, null, Y(H), 'S1', { below: true, dx: 8 });
    at(4.0, .04, .45); [0, 1, 2, 3].forEach(i => dimV(Y(389 + 44 * i), Y(433 + 44 * i), X(-58), X(0), X(0), 'H4')); dimV(Y(0), Y(H), X(-96), X(-62), X(-62), '(REF ' + H + ')');
    at(4.15, .012, .35); RCH.slice(5).forEach(rch);
    at(4.5, .05, .45); rad(X(0), Y(H), 24 * k, 'bl', 'R1', 22); rad(X(579), Y(625), 14 * k, 'br', 'R3', 16);
    at(4.7, .04, .4); nb(X(67), Y(103), 2); nb(X(566), Y(131), 3); nb(X(566), Y(359), 3); nb(X(530), Y(257), 4); nb(X(566), Y(322), 5); nb(X(589), Y(411), 6); nb(X(150), Y(635), 7); nb(X(450), Y(635), 8); nb(X(-14), Y(40), 9);
    at(4.85, .06, .45); detailRef(X(8), Y(8), 14, 'DETAIL C', X(-30), Y(-12)); detailRef(X(150), Y(233), 40, 'DETAIL D', X(-24), Y(260)); detailRef(X(300), Y(601), 38, 'DETAIL E', X(-28), Y(612));
    at(5.0, .1, .5); title(X(300), Y(H + 78), 'Plan view', 'Scale 0.85:1 · reference W = 600, S1 = 20 · heights (REF)');

    /* ---------- exploded view: canvas + refraction static, container / tracks / slots lift off the plan ---------- */
    const sc = .38, TX = 430, TY = 822, gap = 44, ia = .94 * sc, ib = .17 * sc, ic = -.34 * sc, id = .47 * sc;
    const P = (x, y, z) => [TX + ia * x + ic * y, TY + ib * x + id * y - z];
    const uIso = 1 / Math.sqrt(ia * id - ib * ic);
    const G = z => { const g = mk('g', { transform: 'matrix(' + ia + ',' + ib + ',' + ic + ',' + id + ',' + TX + ',' + (TY - z) + ')' }); g.style.setProperty('--u', uIso); return g; };
    at(6.15, .12, .8); let g = G(0); const cv = rr(-20, -20, 640, H + 40, 0, 'hs', g); cv.setAttribute('fill', HAT); cv.setAttribute('fill-opacity', '.3');
    g = G(gap); const gl = rr(0, 0, W, H, 24, 'hs', g); gl.setAttribute('fill', HAT); gl.setAttribute('fill-opacity', '.6');
    noreg = 1; const MG = this.morph = [];
    const mg = (z, a0) => { const g2 = mk('g', {}); g2.style.opacity = 0; MG.push({ g: g2, z: z, a: a0 }); return g2; };
    let q = mg(gap * 2, 5.4); rr(0, 0, W, H, 24, 'tint', q); rr(5, 5, 590, 636, 19, 'ph', q);
    q = mg(gap * 3, 5.5); MET.forEach(y => rr(149, y + 4, 366, 8, 4, 'well', q)); rr(21, 299, 558, 8, 4, 'well', q);
    q = mg(gap * 4, 5.6); rr(21, 25, 430, 16, 2, 'slot', q); rr(459, 21, 120, 24, 12, 'hug', q); xbox(21, 57, 40, 40, q); rr(73, 59, 402, 38, 2, 'slot', q); rr(483, 65, 96, 24, 12, 'hug', q);
    rr(21, 109, 558, 44, 2, 'slot', q); rr(21, 169, 410, 16, 2, 'slot', q); rr(439, 165, 140, 24, 2, 'hug', q); MET.forEach(y => { rr(21, y, 120, 16, 2, 'slot', q); rr(523, y, 56, 16, 2, 'slot', q); }); rr(21, 249, 200, 16, 2, 'slot', q);
    rr(21, 277, 200, 14, 2, 'slot', q); rr(21, 315, 558, 14, 2, 'slot', q); rr(21, 341, 558, 36, 2, 'slot', q); [0, 1, 2, 3].forEach(i => rr(21, 403 + 44 * i, 558, 16, 2, 'slot', q)); rr(21, 577, 273, 48, 14, 'solid', q); rr(306, 577, 273, 48, 14, 'outl', q);
    noreg = 0; this.iso = [ia, ib, ic, id, TX, TY]; this.flat = [k, 0, 0, k, PX, PY];
    at(6.85, .04, .45); [[0, 0], [W, 0], [W, H], [0, H]].forEach(([x, y]) => { const p1 = P(x, y, gap), p2 = P(x, y, gap * 4); mk('line', { x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1], class: 'ph' }); });
    at(7.0, .07, .45); const LX = 320;
    [[0, [-20, H + 20], 944, 'L0 · Canvas', 'Page backdrop'], [gap, [0, H], 898, 'L1 · Glass refraction', 'Blur · displacement [TBD]'], [gap * 2, [0, H], 852, 'L2 · Container + tint', 'R1 · B · tint [TBD] · shadow Y BL SP'], [gap * 3, [149, 213], 722, 'L3 · Inset meter tracks', 'H6 · R5'], [gap * 4, [21, 625], 770, 'L4 · Slots & controls', 'Chips · slots · rows · actions']].forEach(([z, [x, y], ly, t, st]) => {
      const p1 = P(x, y, z); mk('circle', { cx: p1[0], cy: p1[1], r: 1.8, class: 'dot' }); mk('polyline', { points: p1[0] + ',' + p1[1] + ' ' + (LX + 10) + ',' + ly + ' ' + LX + ',' + ly, class: 'lead' });
      tx(LX - 4, ly - 2, t, 'vt', { 'text-anchor': 'end' }); tx(LX - 4, ly + 11, st, 'dts', { 'text-anchor': 'end' }); });
    at(7.5, .1, .5); title(470, TY + 178, 'Exploded view', 'Axonometric · z gaps not to scale');

    /* ---------- the rest of the sheet, drawn after the pull-back ---------- */
    at(7.7, 0, 1.6); rr(20, 20, 1860, 1020, 16, 'border');
    at(8.55, .04, .4); notes([[1, 'Chips are H7 high with R4. Trails hug, min gap S4 to the flex slot.'], [2, 'Lead Z1 is a square or circle. Gap S5 to the title slot.'], [3, 'Headline and meta slots wrap. Row heights hug; overall height is REF.'], [4, 'Meter tracks H6 with R5 are inset surfaces. Block gaps S8 [TBD].'], [5, 'The confidence bar is not a probability; the note slot says so.'], [6, 'Disclosure rows H4 = 44 and actions H3 = 48 both meet T1 = 44.'], [7, 'Actions fill W2 = (W − 2·S1 − S7) ÷ 2 each. A solid, B outline.'], [8, 'Below W 600: S1 = 16 and the footer is sticky to the card bottom.'], [9, 'Inner radius R2 = R1 − B − S6. S6 [TBD], drawn schematic.'], [10, 'Do not clip the shadow: keep E1 above, E2 each side, E3 below.'], [0, 'Glass tint, blur and refraction values [TBD]. Targets, not measured.']]);
    at(8.8, .006, .25); let yy = table(1606, 86, 'Spacing', [['S1', 'container-pad', '16 / 20'], ['S3', 'stack-gap', '12'], ['S4', 'gap-min', '8'], ['S5', 'lead-gap', '12'], ['S6', 'inner-inset', '[TBD]'], ['S7', 'button-gap', '12'], ['S8', 'block-gap', '[TBD]']]);
    yy = table(1606, yy, 'Size', [['B', 'rim', '1'], ['W', 'card-w', '288 to 720'], ['W2', 'action-w', '(W−2·S1−S7)÷2'], ['Z1', 'lead', '40'], ['I1', 'icon', '20'], ['H3', 'action-h', '48'], ['H4', 'row-h', '44'], ['H6', 'meter-h', '8'], ['H7', 'chip-h', '24'], ['T1', 'touch-min', '44']]);
    yy = table(1606, yy, 'Radius', [['R1', 'r-container', '24'], ['R2', 'r-inner', 'R1−B−S6 = [TBD]'], ['R3', 'r-button', '14'], ['R4', 'r-pill', 'H7÷2 = 12'], ['R5', 'r-meter', 'H6÷2 = 4']]);
    yy = table(1606, yy, 'Shadow', [['Y', 'shadow-y', '8'], ['BL', 'shadow-blur', '32'], ['SP', 'shadow-spread', '0'], ['E1', 'env-top', 'BL+SP−Y = 24'], ['E2', 'env-side', 'BL+SP = 32'], ['E3', 'env-bottom', 'BL+SP+Y = 40']]);
    { const s = .28, EX = 110, EY = 372, ex = v => EX + v * s, ey = v => EY + v * s; at(9.0, .05, .45);
      rr(ex(-32), ey(-24), 664 * s, (H + 64) * s, 0, 'env'); const fp = rr(ex(0), ey(8), W * s, H * s, 24 * s, 'hs'); fp.setAttribute('fill', HAT);
      const cr = rr(ex(0), ey(0), W * s, H * s, 24 * s, 'obj'); cr.setAttribute('fill-opacity', '.85');
      dimV(ey(-24), ey(0), ex(120), ex(-32), ex(0), 'E1', { side: 'r' }); dimH(ex(-32), ex(0), ey(H + 80), ey(H + 40), ey(H), 'E2', { below: true }); dimH(ex(600), ex(632), ey(H + 80), ey(H), ey(H + 40), 'E2', { below: true });
      dimV(ey(H), ey(H + 40), ex(300), null, null, 'E3', { side: 'r' }); tx(ex(300), ey(H / 2) + 4, 'Container', 'sl', { 'text-anchor': 'middle' }); nb(ex(632) + 14, ey(-24) + 8, 10);
      title(ex(300), ey(H + 80) + 40, 'Shadow envelope', 'Scale 0.28:1 · E1 / E2 / E3 from Y, BL, SP'); }
    { const q2 = 1.5, DX = 380, DY = 390, DXx = u => DX + u * q2, DYy = v => DY + v * q2; at(9.3, .03, .45);
      const R = (x, y, w, h, rx, c, l, al) => { rr(DXx(x), DYy(y), w * q2, h * q2, rx * q2, c); if (l) slotLabel(DXx(x), DYy(y), w * q2, h * q2, l, al); };
      [[0, 'A'], [24, 'B']].forEach(([y, n]) => { R(0, y, 56, 16, 2, 'slot', 'Label · ' + n, 'l'); R(64, y + 4, 72, 8, 4, 'well'); R(64, y + 4, 44, 8, 4, 'hug'); R(144, y, 36, 16, 2, 'slot', 'Value'); });
      R(0, 48, 100, 16, 2, 'slot', 'EV value slot', 'l'); R(0, 76, 100, 14, 2, 'slot', 'Label slot', 'l'); R(0, 98, 180, 8, 4, 'well'); R(0, 98, 110, 8, 4, 'hug'); R(0, 114, 180, 14, 2, 'slot', 'Note slot · not a probability');
      const t2 = DYy(-12); dimH(DXx(0), DXx(56), t2, DYy(0), DYy(0), 'HUG', { c: 'dts' }); dimH(DXx(56), DXx(64), t2, null, DYy(4), 'S4', { dx: -2 }); dimH(DXx(64), DXx(136), t2, null, DYy(4), 'FLEX', { c: 'dts' }); dimH(DXx(136), DXx(144), t2, null, DYy(0), 'S4', { dx: 2 }); dimH(DXx(144), DXx(180), t2, null, DYy(0), 'HUG', { c: 'dts', dx: 4 });
      [[16, 24, 'S8'], [40, 48, 'S8'], [64, 76, 'S3'], [90, 98, 'S8'], [106, 114, 'S8']].forEach(([a, b, l]) => dimV(DYy(a), DYy(b), DXx(-10), DXx(0), DXx(0), l, { side: 'l' }));
      dimV(DYy(98), DYy(106), DXx(196), DXx(180), DXx(180), 'H6', { side: 'r' }); rad(DXx(180), DYy(106), 4 * q2, 'br', 'R5', 12); nb(DXx(190), DYy(8), 4);
      title(DXx(90), DYy(128) + 34, 'Detail D · meter and confidence', 'Scale 1.5:1 · widths schematic'); }
    { const FX = 790, FY = 850; at(9.6, .04, .5);
      rr(FX, FY, 150, 96, 28, 'solid'); rr(FX + 174, FY, 150, 96, 28, 'outl');
      [FX, FX + 174].forEach(x => { xbox(x + 20, FY + 28, 40, 40); rr(x + 70, FY + 32, 66, 32, 3, 'slot'); slotLabel(x + 70, FY + 32, 66, 32, 'Label'); });
      rr(FX + 170, FY + 4, 158, 88, 12, 'ph');
      const t3 = FY - 14; dimH(FX, FX + 150, t3, FY, FY, 'W2 · FILL', { c: 'dts' }); dimH(FX + 150, FX + 174, t3, null, FY, 'S7'); dimH(FX + 174, FX + 324, t3, null, FY, 'W2 · FILL', { c: 'dts' });
      dimV(FY, FY + 96, FX - 14, FX, FX, 'H3', { side: 'l' }); dimV(FY + 4, FY + 92, FX + 346, FX + 328, FX + 328, 'T1', { side: 'r' });
      dimH(FX + 20, FX + 60, FY + 112, FY + 68, FY + 68, 'I1', { below: true }); rad(FX + 324, FY + 96, 28, 'br', 'R3', 12);
      tx(FX + 174, FY + 112, 'Hit area = H3 (48) ≥ T1 (44)', 'dts'); tx(FX + 75, FY - 34, 'Action A · solid', 'sl', { 'text-anchor': 'middle' }); tx(FX + 249, FY - 34, 'Action B · outline', 'sl', { 'text-anchor': 'middle' });
      nb(FX + 162, FY + 108, 7); nb(FX + 162, FY + 126, 8); tx(FX + 174, FY + 130, 'Sticky below W 600', 'dts');
      title(FX + 162, FY + 158, 'Detail E · footer actions', 'Scale 2:1 · hit area vs drawn height · widths schematic'); }
    { const K = 3, CX = 1210, CY = 960, CP = (u, v) => [CX + u * K, CY - v * K]; at(10.0, .07, .55);
      const arc = (o, rr2) => { const a1 = CP(o, 44), a2 = CP(o, 24), a3 = CP(24, o), a4 = CP(44, o); return 'M' + a1 + ' L' + a2 + ' A' + rr2 * K + ' ' + rr2 * K + ' 0 0 0 ' + a3 + ' L' + a4; };
      mk('path', { d: arc(0, 24), class: 'obj', fill: 'none' }); mk('path', { d: arc(1, 23), class: 'thin' }); mk('path', { d: arc(5, 19), class: 'ph' });
      const cc = CP(24, 24); mk('path', { d: 'M' + (cc[0] - 7) + ',' + cc[1] + ' h14 M' + cc[0] + ',' + (cc[1] - 7) + ' v14', class: 'thin' });
      [[24, 'R1', 205], [19, 'R2', 250]].forEach(([rq, l, dg], i) => { const a = dg * Math.PI / 180, ex = cc[0] + rq * K * Math.cos(a), ey = cc[1] - rq * K * Math.sin(a); mk('line', { x1: cc[0], y1: cc[1], x2: ex, y2: ey, class: 'dl', 'marker-end': A }); tx(i ? (cc[0] + ex) / 2 + 8 : (cc[0] + ex) / 2 - 6, i ? (cc[1] + ey) / 2 + 2 : (cc[1] + ey) / 2 - 6, l, 'dt', { 'text-anchor': i ? 'start' : 'end' }); });
      dimH(CP(0, 0)[0], CP(1, 0)[0], CP(0, 40)[1], CP(0, 44)[1], CP(1, 44)[1], 'B', { dx: -10 }); dimH(CP(1, 0)[0], CP(5, 0)[0], CP(0, 40)[1], null, CP(5, 44)[1], 'S6 [TBD]', { dx: 26 });
      tx(cc[0] + 10, cc[1] - 10, 'Shared center', 'dts'); tx(CP(12, 36)[0], CP(12, 36)[1], 'R2 = R1 − B − S6', 'dt'); nb(CP(44, 44)[0] + 4, CP(44, 44)[1], 9);
      title(CX + 66, CY + 30, 'Detail C · nested corner', 'Scale 3:1 · S6 schematic'); }
    { const q3 = 1.5, y0 = yy + 60, L = 30; at(10.3, .05, .5);
      [['R1', 'Container', 24], ['R2', 'Inner', 19], ['R3', 'Button', 14], ['R4', 'Pill', 12], ['R5', 'Meter', 4]].forEach(([c, n, rq], i) => { const x0 = 1610 + i * 50, RP = (u, v) => [x0 + u * q3, y0 - v * q3];
        mk('path', { d: 'M' + RP(0, L) + ' L' + RP(0, rq) + ' A' + rq * q3 + ' ' + rq * q3 + ' 0 0 0 ' + RP(rq, 0) + ' L' + RP(L, 0), class: 'obj', fill: 'none' });
        const cc = RP(rq, rq); mk('path', { d: 'M' + (cc[0] - 4) + ',' + cc[1] + ' h8 M' + cc[0] + ',' + (cc[1] - 4) + ' v8', class: 'thin' });
        const a = 225 * Math.PI / 180; if (rq > 6) mk('line', { x1: cc[0], y1: cc[1], x2: cc[0] + rq * q3 * Math.cos(a), y2: cc[1] - rq * q3 * Math.sin(a), class: 'dl', 'marker-end': A });
        tx(x0 + L * q3 / 2 + 2, y0 - L * q3 + 14, c, 'dt'); tx(x0, y0 + (i % 2 ? 28 : 16), n, 'dts'); });
      tx(1610, y0 + 40, 'R2 drawn schematic (S6 [TBD])', 'dts'); title(1730, y0 + 66, 'Radius details', 'Scale 1.5:1'); }
  },
  render(t) {
    t = t / 0.85;
    let i = 0; while (i < DW_CAM.length - 2 && t > DW_CAM[i + 1].t) i++;
    const c0 = DW_CAM[i], c1 = DW_CAM[i + 1], p = eio(seg(t, c0.t, c1.t));
    const z = Math.exp(lerp(Math.log(c0.z), Math.log(c1.z), p)), cx = lerp(c0.cx, c1.cx, p), cy = lerp(c0.cy, c1.cy, p);
    this.cam.transform = 'translate(' + (960 - cx * z) + 'px,' + (540 - cy * z) + 'px) scale(' + z + ')';
    for (const it of this.reg) {
      let v = clamp01((t - it.a) / (it.b - it.a)); v = Math.round(v * 400) / 400;
      if (v === it.last) continue; it.last = v; const s = it.e.style;
      if (it.k === 'f') { s.opacity = eo(v); continue; }
      const e = eio(v); s.opacity = Math.min(1, v * 6);
      if (v >= 1) { s.strokeDasharray = ''; s.strokeDashoffset = ''; } else { s.strokeDasharray = '1 2'; s.strokeDashoffset = 1 - e; }
      s.fillOpacity = eo(seg(v, .55, 1));
    }
    const F = this.flat, I = this.iso;
    this.morph.forEach(m => {
      const v = eio(seg(t, m.a, m.a + 1.5)), M = F.map((f, n) => lerp(f, I[n], v));
      M[5] -= m.z * v;
      m.g.style.opacity = eo(seg(t, m.a + 0.05, m.a + 0.5));
      const fo = eo(seg(t, m.a + 0.55, m.a + 1.25)); if (fo !== m.fo) { m.fo = fo; m.fills = m.fills || m.g.querySelectorAll('.obj,.well,.hug,.tint,.solid,.outl'); m.fills.forEach(e => { e.style.fillOpacity = fo; }); }
      m.g.setAttribute('transform', 'matrix(' + M.join(',') + ')');
      m.g.style.setProperty('--u', 1 / Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2])));
    });
  },
});
