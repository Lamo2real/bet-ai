// Drawing kit for the dimensional sheets: monochrome SVG built as strings.
// Every element carries data-o (draw order) and data-k (d = drawn stroke, f = faded) so the
// motion films can replay the sheet as a pen drawing it. Units are sheet units (1700 x 1060).

export const INK = '#111111';

/** First vertical gap between two stacked, visible page blocks (depth 1). */
export function stackedPair(d) {
  const top = d.blocks.filter((b) => b.depth === 1 && b.w > 8 && b.h > 8);
  for (let i = 1; i < top.length; i++) {
    const a = top[i - 1], b = top[i];
    if (b.y >= a.y + a.h - 0.5) return [a, b];
  }
  return null;
}
export const GRAY = ['#f4f4f4', '#e9e9e9', '#d6d6d6', '#9a9a9a', '#5c5c5c'];

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const n = (v) => Math.round(v * 10) / 10;

export function makeSheet(id) {
  const out = [];
  let order = 0;
  let group = 'base';
  const g = (name) => { group = name; };
  const push = (kind, tag) => {
    out.push(tag.replace(/^<(\w+)/, `<$1 data-k="${kind}" data-o="${order++}" data-g="${group}"`));
  };
  const S = {
    id,
    out,
    g,
    raw: (s) => out.push(s),
    line(x1, y1, x2, y2, cls = 'dim') {
      push(cls === 'obj' || cls === 'dim' || cls === 'ext' || cls === 'lead' ? 'd' : 'f',
        `<path class="${cls}" pathLength="1" d="M${n(x1)} ${n(y1)}L${n(x2)} ${n(y2)}"/>`);
    },
    path(d, cls = 'obj', kind = 'd') { push(kind, `<path class="${cls}" pathLength="1" d="${d}"/>`); },
    rect(x, y, w, h, r = 0, cls = 'obj', kind) {
      const rr = Math.max(0, Math.min(r, w / 2, h / 2));
      const k = kind ?? (/slot|phantom|env|hatch|fillonly/.test(cls) ? 'f' : 'd');
      // rounded rect as a path so the pen effect can draw it from the top-left corner
      const d = rr > 0
        ? `M${n(x + rr)} ${n(y)}H${n(x + w - rr)}A${n(rr)} ${n(rr)} 0 0 1 ${n(x + w)} ${n(y + rr)}V${n(y + h - rr)}A${n(rr)} ${n(rr)} 0 0 1 ${n(x + w - rr)} ${n(y + h)}H${n(x + rr)}A${n(rr)} ${n(rr)} 0 0 1 ${n(x)} ${n(y + h - rr)}V${n(y + rr)}A${n(rr)} ${n(rr)} 0 0 1 ${n(x + rr)} ${n(y)}Z`
        : `M${n(x)} ${n(y)}H${n(x + w)}V${n(y + h)}H${n(x)}Z`;
      push(k, `<path class="${cls}" pathLength="1" d="${d}"/>`);
    },
    text(x, y, s, cls = 'dimt', anchor = 'middle', rot = 0) {
      const tr = rot ? ` transform="rotate(${rot} ${n(x)} ${n(y)})"` : '';
      push('f', `<text class="${cls}" x="${n(x)}" y="${n(y)}" text-anchor="${anchor}"${tr}>${esc(s)}</text>`);
    },
    arrow(x, y, ang) {
      const a = (ang * Math.PI) / 180, L = 7, W = 2.4;
      const bx = x - L * Math.cos(a), by = y - L * Math.sin(a);
      const px = -Math.sin(a) * W, py = Math.cos(a) * W;
      push('f', `<path class="arw" d="M${n(x)} ${n(y)}L${n(bx + px)} ${n(by + py)}L${n(bx - px)} ${n(by - py)}Z"/>`);
    },
    // horizontal dimension between x1 and x2 at height y; extension lines from e1/e2 (feature y)
    dimH(x1, x2, y, e1, e2, label, o = {}) {
      if (e1 != null) S.line(x1, e1 + (e1 < y ? 3 : -3), x1, y + (e1 < y ? 5 : -5), 'ext');
      if (e2 != null) S.line(x2, e2 + (e2 < y ? 3 : -3), x2, y + (e2 < y ? 5 : -5), 'ext');
      const span = Math.abs(x2 - x1);
      if (span < 28) {
        S.line(x1 - 14, y, x2 + 14, y);
        S.arrow(x1, y, 0); S.arrow(x2, y, 180);
      } else {
        S.line(x1, y, x2, y);
        S.arrow(x1, y, 180); S.arrow(x2, y, 0);
      }
      const tx = (span < 28 ? x2 + 16 + (o.dx ?? 0) : (x1 + x2) / 2 + (o.dx ?? 0));
      S.text(tx, y + (o.below ? 13 : -4) + (o.dy ?? 0), label, 'dimt', span < 28 ? 'start' : 'middle');
    },
    dimV(y1, y2, x, e1, e2, label, o = {}) {
      if (e1 != null) S.line(e1 + (e1 < x ? 3 : -3), y1, x + (e1 < x ? 5 : -5), y1, 'ext');
      if (e2 != null) S.line(e2 + (e2 < x ? 3 : -3), y2, x + (e2 < x ? 5 : -5), y2, 'ext');
      const span = Math.abs(y2 - y1);
      if (span < 28) {
        S.line(x, y1 - 14, x, y2 + 14);
        S.arrow(x, y1, 90); S.arrow(x, y2, -90);
      } else {
        S.line(x, y1, x, y2);
        S.arrow(x, y1, -90); S.arrow(x, y2, 90);
      }
      if (o.side === 'l') S.text(x - 5, (y1 + y2) / 2 + 4 + (o.dy ?? 0), label, 'dimt', 'end');
      else if (o.side === 'r') S.text(x + 5, (y1 + y2) / 2 + 4 + (o.dy ?? 0), label, 'dimt', 'start');
      else S.text(x - 5, (y1 + y2) / 2, label, 'dimt', 'middle', -90);
    },
    callout(px, py, ex, ey, label, dir = 1) {
      push('f', `<circle class="dot" cx="${n(px)}" cy="${n(py)}" r="1.8"/>`);
      S.line(px, py, ex, ey, 'lead');
      S.line(ex, ey, ex + 14 * dir, ey, 'lead');
      S.text(ex + 18 * dir, ey + 3.5, label, 'callt', dir > 0 ? 'start' : 'end');
    },
    nb(x, y, num) {
      S.rect(x - 7, y - 7, 14, 14, 0, 'nbox');
      S.text(x, y + 3.5, String(num), 'nbt');
    },
    detailRef(cx, cy, r, label, lx, ly) {
      push('f', `<circle class="det" cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}"/>`);
      S.line(cx + r * 0.7, cy + r * 0.7, lx, ly, 'lead');
      S.text(lx + 4, ly + 4, label, 'callt', 'start');
    },
    rad(cx, cy, r, corner, label, len = 30) {
      // leader from the arc midpoint outward
      // (cx, cy) is the outer corner point of the box; the arc midpoint sits r(1 - 1/sqrt2) inside it
      const sx = corner.includes('r') ? 1 : -1, sy = corner.includes('b') ? 1 : -1;
      const ax = cx - sx * r * (1 - Math.SQRT1_2), ay = cy - sy * r * (1 - Math.SQRT1_2);
      S.callout(ax, ay, ax + sx * len, ay + sy * len, label, sx);
    },
    title(x, y, t, sub) {
      S.text(x, y, t, 'vt', 'middle');
      if (sub) S.text(x, y + 14, sub, 'vst', 'middle');
    },
    table(x, y, title, rows) {
      const W = [34, 116, 88], rowH = 17;
      S.rect(x, y, W[0] + W[1] + W[2], 20 + rows.length * rowH, 0, 'tbl');
      S.text(x + 6, y + 14, title, 'tblh', 'start');
      rows.forEach((r, i) => {
        const yy = y + 20 + i * rowH;
        S.line(x, yy, x + W[0] + W[1] + W[2], yy, 'tblr');
        S.text(x + 5, yy + 12, r[0], 'tblc', 'start');
        S.text(x + W[0] + 5, yy + 12, r[1], 'tblv', 'start');
        S.text(x + W[0] + W[1] + 5, yy + 12, r[2], 'tblv', 'start');
      });
      return y + 20 + rows.length * rowH + 14;
    },
    notes(x, y, items, width = 290) {
      S.text(x, y, 'NOTES', 'vt', 'start');
      let yy = y + 18;
      for (const [num, txt] of items) {
        const words = String(txt).split(' ');
        const lines = [];
        let cur = '';
        const max = Math.floor((width - 24) / 5.6);
        for (const w of words) {
          if ((cur + ' ' + w).trim().length > max) { lines.push(cur.trim()); cur = w; } else cur += ' ' + w;
        }
        if (cur.trim()) lines.push(cur.trim());
        if (num) S.nb(x + 7, yy - 3.5, num);
        lines.forEach((l, i) => S.text(x + 22, yy + i * 12, l, 'notet', 'start'));
        yy += lines.length * 12 + 6;
      }
      return yy;
    },
  };
  return S;
}

export const SHEET_CSS = `
.dw{font-family:Arimo,Helvetica,Arial,sans-serif}
.dw .obj{fill:none;stroke:${INK};stroke-width:1.6}
.dw .obj2{fill:${GRAY[0]};stroke:${INK};stroke-width:1.2}
.dw .hug{fill:${GRAY[1]};stroke:${INK};stroke-width:0.9}
.dw .inset{fill:${GRAY[0]};stroke:${GRAY[4]};stroke-width:0.8}
.dw .slot{fill:none;stroke:${GRAY[4]};stroke-width:0.8;stroke-dasharray:4 3}
.dw .phantom{fill:none;stroke:${GRAY[3]};stroke-width:0.8;stroke-dasharray:14 4}
.dw .env{fill:none;stroke:${INK};stroke-width:0.8;stroke-dasharray:12 3 2 3}
.dw .cl{fill:none;stroke:${GRAY[3]};stroke-width:0.6;stroke-dasharray:12 3 2 3}
.dw .hatchf{stroke:${GRAY[4]};stroke-width:0.6}
.dw .dim{fill:none;stroke:${INK};stroke-width:0.7}
.dw .ext{fill:none;stroke:${INK};stroke-width:0.55}
.dw .lead{fill:none;stroke:${INK};stroke-width:0.6}
.dw .arw{fill:${INK}}
.dw .dot{fill:${INK}}
.dw .det{fill:none;stroke:${INK};stroke-width:0.8;stroke-dasharray:5 3}
.dw .nbox{fill:#fff;stroke:${INK};stroke-width:0.8}
.dw .tbl{fill:#fff;stroke:${INK};stroke-width:1}
.dw .tblr{stroke:${INK};stroke-width:0.5}
.dw .frame{fill:none;stroke:${INK};stroke-width:1.2}
.dw .brk{fill:none;stroke:${INK};stroke-width:0.8}
.dw text{fill:${INK};paint-order:stroke;stroke:#fff;stroke-width:3px;stroke-linejoin:round}
.dw .dimt{font-size:11px}
.dw .callt{font-size:9.5px;letter-spacing:.04em}
.dw .slott{font-size:8px;letter-spacing:.08em;fill:${GRAY[4]}}
.dw .nbt{font-size:9px;font-weight:700}
.dw .vt{font-size:12px;letter-spacing:.14em;font-weight:700}
.dw .vst{font-size:9.5px;letter-spacing:.06em;fill:${GRAY[4]}}
.dw .tblh{font-size:10px;letter-spacing:.12em;font-weight:700}
.dw .tblc{font-size:9.5px;font-weight:700}
.dw .tblv{font-size:9.5px}
.dw .notet{font-size:9.5px}
.dw .ff{vector-effect:non-scaling-stroke}
`;
