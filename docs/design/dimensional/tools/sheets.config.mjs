// Per-screen content for the dimensional sheets: notes (FIXED / RECORDED), codes and tables.
// Values in tables come from measurements.json (measured) or tokens.css (token), never guessed.

const sh = (Y, BL, SP) => ({ Y, BL, SP, E1: BL + SP - Y, E2: BL + SP, E3: BL + SP + Y });
export const TOKENS = {
  shadow2: sh(10, 30, -6), // --shadow-2, cards and panels
  shadow3: sh(24, 60, -12), // --shadow-3, the floating bottom bar and rail
};

const px = (v) => `${Math.round(v * 10) / 10}`;
import { stackedPair } from './kit.mjs';
const firstGap = (d) => {
  const p = stackedPair(d);
  return p ? px(p[1].y - (p[0].y + p[0].h)) : '[TBD]';
};

/** The top bar Download button, tablet and desktop (it never shows on phones). */
const dlSize = ({ tablet: T, desktop: D }) =>
  [T, D].map((v) => (v.download ? `${v.download.w} × ${v.download.h}` : 'none')).join(' / ');

function shellTable(data) {
  const { phone: P, tablet: T, desktop: D } = data;
  return ['SHELL', [
    ['NI', 'nav-inset', '16 = space-4'],
    ['GP', 'gutter (phone)', `${px(P.main.x)} · fluid`],
    ['GT', 'gap (tablet)', '24 = space-6'],
    ['GD', 'gap (desktop)', '32 = space-8'],
    ['RW', 'rail-w', '96'],
    ['SW', 'sidebar-w', '264'],
    ['NB', 'bottom-nav-h', '60 = BT + 2 × BP'],
    ['BO', 'bar offset', 'max(12, safe-bottom − 8): 12 · 26 Face ID'],
    ['CM', 'content-max', '1240'],
    ['W', 'content w p/t/d', `${P.main.w} / ${T.main.w} / ${D.main.w}`],
    ['S0', 'column top pad', '16 = space-4'],
    ['H1', 'topbar h p/t/d HUG', `${P.topbar.h} / ${T.topbar.h} / ${D.topbar.h}`],
    ['T1', 'touch-min', '44'],
  ]];
}

function spacingTable(data, rows = []) {
  const { phone: P, tablet: T, desktop: D } = data;
  return ['SPACING', [
    ['S1', 'page gap p/t/d', `${firstGap(P)} / ${firstGap(T)} / ${firstGap(D)}`],
    ['S2', 'section / grid gap', '16 = space-4'],
    ['P1', 'card-pad-block', '20 p · 24 t/d'],
    ['P2', 'card-pad-inline', '16 · 20 ≥480 · 24 ≥768'],
    ...rows,
  ]];
}

const radiusTable = (rows) => ['RADIUS', rows];
const shadowTable = (code, s) => ['SHADOW', [
  ['', code, ''],
  ['Y', 'offset y', `${s.Y}`],
  ['BL', 'blur', `${s.BL}`],
  ['SP', 'spread', `${s.SP}`],
  ['E1', 'top = BL+SP−Y', `${s.E1}`],
  ['E2', 'side = BL+SP', `${s.E2}`],
  ['E3', 'bottom = BL+SP+Y', `${s.E3}`],
]];
function typeTable(data) {
  const { phone: P, tablet: T, desktop: D } = data;
  return ['TYPE', [
    ['T1', 'h1 p/t/d · serif 400', `${P.h1.font} / ${T.h1.font} / ${D.h1.font}`],
    ['T2', 'h2 text-xl', '20 to 24'],
    ['T3', 'h3 text-lg', '17 to 19'],
    ['T4', 'body text-md', '16'],
    ['T5', 'small text-xs', '12'],
  ]];
}

const CARD_RADII = [['R1', 22], ['R3', 16], ['RP', 28], ['R4', 14]];
const cardRadius = (extra = []) => radiusTable([
  ['R1', 'radius-lg (card)', '22'],
  ['RP', 'radius-xl (panel)', '28'],
  ['R3', 'radius-md (control)', '16'],
  ['R4', 'pill = h ÷ 2', 'radius-pill'],
  ...extra,
]);
// Safer gambling note in the ACCEPT BET sheet, from the measured part (measure.mjs `parts`).
function rgRows(data) {
  const n = (vp) => data[vp].parts?.['.accept-sheet .rg-note'];
  const p = n('phone');
  if (!p) return [['RG', 'safer gambling note', '[TBD] not measured']];
  const link = p.kids.find((k) => /rg-note__link/.test(k.name));
  return [
    ['RG', 'note pad-top', String(p.pad[0])],
    ['RGL', 'note line gap', String(p.gap[0])],
    ['RGW', 'note w p/t/d', `${p.w} / ${n('tablet')?.w ?? '[TBD]'} / ${n('desktop')?.w ?? '[TBD]'}`],
    ['RGT', 'note text · link h', `${p.font} · ${link ? link.h : '[TBD]'}`],
  ];
}

const std = (extraSpacing = [], extraRadius = [], shadow = ['SHADOW-2', TOKENS.shadow2]) => (data) => [
  shellTable(data),
  spacingTable(data, extraSpacing),
  cardRadius(extraRadius),
  shadowTable(...shadow),
  typeTable(data),
];
const KV = [
  ['NI', 'nav-inset 16'],
  ['GP', 'gutter clamp(16..32)'],
  ['P1 · P2', 'card-pad 20·16 → 24·24'],
  ['S1', 'page gap 32'],
  ['R1', 'card 22 · panel 28'],
  ['R2', 'inner = r1 − p'],
  ['T1', 'touch 44'],
];

/** A measured glass surface without its refraction and LITE layers (not slots). */
const glassFree = (det) => (det ? { ...det, kids: det.kids.filter((k) => !/lg__/.test(k.name)) } : null);

const navDetail = (vp) => (data) => {
  const d = data[vp];
  return { ...d.nav, kids: d.navItems.filter((k) => k.h >= 20).map((k) => ({ depth: 1, ...k })) };
};

export const SHEETS = [
  {
    key: 'shell', dwg: 'UI-SCR-001', measure: 'overview', title: 'App shell and navigation',
    scope: 'Column, top bar and the three navigation forms: bottom bar (phone), rail (tablet), sidebar (desktop).',
    notes: [
      [1, 'Navigation by width: bottom bar under 768 (and on touch screens under 500 tall, so phone landscape), rail 768 to 1179, sidebar 1180 and up.'],
      [2, 'FIXED: one nav inset NI = 16 for bar, rail and sidebar (was 10, 12 and 16). The bar now lines up with the phone gutter GP and the rail top lines up with the title.'],
      [3, 'FIXED: nested corners. Phone bar (2026-12-16): a pill, RB = BT ÷ 2 + BP = 30, tab RB − BP = 24. Rail tab R1 − 8 = 18, sidebar item RP − S3 = 28 − 12 = 16. One nav pill per track glides between items with the same radius.'],
      [4, 'Phone bar (2026-12-16): icons only, IB = 24 at stroke 1.75 (2.25 when current), BT = 48 tall tabs, each with its word as hidden text for screen readers. Current tab: pill, heavier stroke and accent, not colour alone. Max width 448, centred. Rail: icons I1 = 20 at stroke 1.5 with the label 4 under, NT 56. Badges start 4 inside the icon end edge and rise 8 above it, so the glyph stays whole, and show 9+. FIXED (2026-12-16): the bar has the chrome tint (0.66), blur 10 and no colour split, so text under it cannot be read. Sign out is pinned in the More sheet footer.'],
      [5, 'FIXED: tablet content has GT = 24 on both sides (the right side used the fluid gutter, about 23).'],
      [6, 'Every tab and item is at least T1 = 44 × 44.'],
      [7, 'Brand (2026-12-16): the mark "the reading" on a 9 × 8 module grid, no tile. Sidebar: BM = 16 tall (2 px modules, 18 × 16) with the wordmark BW = 22 (Geist 560, −0.025em) 8 after it, the line on the text baseline, on a 44 tall home link named "bet-ai, Home" whose padding S3 = 12 puts the mark on the icon line; the tag line under it is 16, so the brand block is 60. Rail: the mark alone at BR = 24 (3 px modules) centred on a 44 × 44 home link, 12 above the first tab. The bar has no mark.'],
      [8, 'Stop betting (2026-12-16, PRD FR-4): the last item of the System group in the rail (Stop) and the sidebar, and the last link of the phone More sheet, also after People for the administrator. Same item box (NT, SI) as every other item; only the icon takes the danger colour, with the word beside it. A link to the Emergency stop leaf with the switch focused, never the current item and never a toggle. Measured as the administrator (People shown, with the brand home link above): the rail items end at 754 of 1080, the sidebar items at 756 of 868: no scrolling.'],
      [9, 'Download (2026-12-17): before Search in a browser tab on a computer, until clicked once. DL = T1 tall, accent hairline pill, "Download for Mac" from 1360, "Download" from 1024, a round icon below. Hidden when the release is read and the file is missing. Centred like the bell, so H1 does not change.'],
      [0, 'Phone content clears the bar: bottom pad = NB + BO + 16 (88, or 102 on Face ID phones). Top bar: one row, title left, chips and bell in a fixed right column on the last baseline, 24 to the content, the same height on every page (an empty eyebrow line keeps it); sticky from 768.'],
    ],
    marks: [[1, 'phone', 'nav'], [2, 'tablet', 'nav'], [5, 'tablet', 'main'], [6, 'desktop', 'nav'], [7, 'desktop', 'nav']],
    details: [
      { label: 'DETAIL A · BOTTOM BAR (PHONE)', el: navDetail('phone') },
      { label: 'DETAIL B · SIDEBAR (DESKTOP)', el: navDetail('desktop'), opts: { maxScale: 0.32 } },
    ],
    nest: { R1: 30, P: 6, pCode: 'BP', formula: 'R2 = RB − BP = 30 − 6 = 24' },
    radii: [['RB', 30], ['R2', 24], ['R1', 26], ['RS', 18], ['RT', 16]],
    shadow: TOKENS.shadow3, shadowCode: 'SHADOW-3 (BAR, RAIL)',
    keyVars: [['NI', 'nav-inset 16'], ['NB', 'bar h 60'], ['BT · NT', 'tab h 48 bar · 56 rail'], ['RW · SW', 'rail 96 · sidebar 264'], ['GT · GD', 'side gap 24 · 32'], ['R2', 'tab = r1 − bp'], ['T1', 'touch 44']],
    tables: (data) => [
      shellTable(data),
      ['NAV', [
        ['BT', 'bar-tab-h (phone)', '48'],
        ['IB', 'bar-icon (phone)', '24'],
        ['BP', 'bar-pad', '6'],
        ['BX', 'bar max w', '448 = 28rem'],
        ['NT', 'nav-tab-h (rail)', '56'],
        ['I1', 'nav-tab-icon (rail, sidebar)', '20'],
        ['RP2', 'rail pad x', '8'],
        ['SI', 'sidebar item h', '44 = T1'],
        ['S3', 'sidebar pad x', '12 = space-3'],
        ['BM', 'brand mark h, sidebar', '16 (module 2)'],
        ['BW', 'wordmark size = BM × 1.375', '22'],
        ['BG', 'mark to word = BM ÷ 2', '8'],
        ['BR', 'brand mark h, rail', '24 (module 3)'],
        ['DL', 'download t/d', dlSize(data)],
      ]],
      radiusTable([
        ['RB', 'bar-radius = BT ÷ 2 + BP', '30'],
        ['R2', 'bar tab = RB − BP', '24'],
        ['R1', 'radius-navbar (rail)', '26'],
        ['RP', 'radius-xl (sidebar)', '28'],
        ['RS', 'rail tab = R1 − RP2', '18'],
        ['RT', 'sidebar item = RP − S3', '16'],
      ]),
      shadowTable('SHADOW-3', TOKENS.shadow3),
      typeTable(data),
    ],
  },
  {
    key: 'overview', dwg: 'UI-SCR-002', measure: 'overview', title: 'Overview',
    scope: 'Home, the desk at a glance: context line and headline, practice notes, money facts and the picks waiting.',
    notes: [
      [1, 'Page rhythm S1 = 32 between sections at every width; 12 from a section head to its card.'],
      [2, 'FIXED (Graduated glass): the greeting is gone; a context line (date, prices checked) and a two sentence headline lead. Stat tiles became one compact money facts list.'],
      [3, 'FIXED: cards and panels share P1 / P2: 20 / 16 under 480, 20 / 20 from 480, 24 / 24 from 768.'],
      [4, 'Desk from 1024: 12 columns, gutter 24, picks 8 and money 4. Phones and tablets: money first, so the money figure is in the first phone screen.'],
      [5, 'Title is fluid: T1 = text-3xl = clamp(30, 1.45rem + 1.9vw, 44), Instrument Serif 400 (2026-12-16, was Geist 600), the same voice as the sign-in headline.'],
      [0, 'Safer gambling footer RG ends the page at S1 = 32: hairline on top, pad-top 16, lines 4 apart, text-sm muted, links at least 24 tall (T5 target).'],
    ],
    marks: [[1, 'phone', 'gap'], [3, 'desktop', 'panel'], [5, 'tablet', 'topbar']],
    details: [{ label: 'DETAIL A · MONEY FACTS (DESKTOP)', vp: 'desktop' }],
    radii: CARD_RADII,
    keyVars: KV,
    tables: std([['MF', 'money fact row', 'pad 12 · gap 4 · figure text-2xl Geist tabular 500'], ['PR', 'pick row', 'pad 12 · price column 144 to 176 · odds Geist tabular 600'], ['RG', 'safer gambling footer', 'pad-top 16 · gap 4 · text-sm']]),
  },
  {
    key: 'picks', dwg: 'UI-SCR-003', measure: 'picks', title: 'Picks',
    scope: 'Recommendation inbox: head, filters and the pick cards with ACCEPT BET and DON\'T BET.',
    notes: [
      [1, 'RECORDED: S1 = 24 between head, list and cards (one continuous list).'],
      [2, 'FIXED: pick card pad uses P1 / P2, like every other card.'],
      [3, 'Wide cards (720 up): two columns, gap 32. Stake left, price and buttons right.'],
      [4, 'ACCEPT BET and DON\'T BET: H 56, R3 = 16, equal width FILL, word plus icon.'],
      [5, 'Phones: the decide bar sticks at NB + NI + 8, once the price block passed it. Nested 24 / 8 / 16.'],
      [0, 'Filter bar: one row of selects 36 tall (44 touch).'],
      [6, 'Price scale: amber marker (ours), neutral (price). Draws in once.'],
      [7, 'Odds roll 220; expiry dims to 60 in place; arrivals rise 8.'],
      [0, 'Scroll at 390, 4x: p95 16.8 ms. IN BUDGET. Hero refracts on fine pointers.'],
    ],
    marks: [[1, 'phone', 'gap'], [2, 'tablet', 'panel'], [3, 'desktop', 'panel']],
    details: [{ label: 'DETAIL A · PICK CARD (DESKTOP)', vp: 'desktop' }],
    nest: { R1: 24, P: 8, pCode: 'S2', formula: 'R3 = RB − S2 = 24 − 8 = 16' },
    radii: [['R1', 22], ['RB', 24], ['R3', 16], ['R4', 14]],
    keyVars: [['S1', 'list gap 24'], ['P1 · P2', 'card pad 20·16 → 24·24'], ['HA', 'decide h 56'], ['R3', 'decide 16'], ['RB', 'bar = r3 + s2'], ['CQ', 'two columns ≥ 720'], ['T1', 'touch 44']],
    tables: std([['HA', 'accept / decline h', '56 (btn-lg)'], ['S3', 'card stack gap', '20 = space-5'], ['CG', 'wide column gap', '32'], ['TB', 'toolbar pad', '16']], [['RB', 'decide bar = R3 + S2', '24']]),
  },
  {
    key: 'accept-decline', dwg: 'UI-SCR-004', measure: 'accept', title: 'Accept sheet and decline',
    scope: 'ACCEPT BET sheet (paper mode) over Picks, and the skipped card DON\'T BET leaves behind.',
    overlay: true,
    notes: [
      [1, 'Bottom sheet on phones, centred 560 from 768.'],
      [2, 'FIXED: phone sheet edges at NI = 16.'],
      [3, 'Sheet pad 8 / 20 / 20, RP = 28.'],
      [4, 'Close is an icon action Z = 44 × 44.'],
      [5, 'DON\'T BET: skipped card, Undo 10 s, nothing sent.'],
      [6, 'FIXED: skipped card pad P1 / P2.'],
      [0, 'Paper mode only. Nothing here submits or implies real money.'],
      [0, 'Open at 390, 4x throttle: p95 16.8 ms (phone sheet LITE). IN BUDGET.'],
      [7, 'In 220, bloom 120 from 768, out 140. Footer sticky, 56 on phones.'],
      [8, 'Skip morph 280; undo line drains from the store deadline.'],
      [0, 'Safer gambling note RG: DETAIL C.'],
    ],
    marks: [[1, 'phone', 'main'], [2, 'tablet', 'main']],
    details: [
      { label: 'DETAIL A · ACCEPT SHEET (PHONE)', vp: 'phone' },
      { label: 'DETAIL B · SKIPPED CARD (PHONE)', el: (_d, M) => M.screens.decline.phone.detail },
      { label: 'DETAIL C · RG NOTE', el: (d) => d.phone.parts?.['.accept-sheet .rg-note'], opts: { padCodes: ['RG', 'RG', 'RG'], gapCode: 'RGL' } },
    ],
    radii: [['RP', 28], ['R1', 22], ['R3', 16], ['R4', 22]],
    keyVars: [['NI', 'sheet edge 16'], ['SW', 'sheet w 560 ≥768'], ['SP', 'pad 8·20·20'], ['RP', 'sheet 28'], ['Z', 'close 44'], ['UN', 'undo 10 s'], ['P1 · P2', 'skipped pad = card']],
    tables: (data) => [
      shellTable(data),
      ['SHEET', [
        ['SW', 'sheet w p/t/d', `${data.phone.detail.w} / ${data.tablet.detail.w} / ${data.desktop.detail.w}`],
        ['SH', 'sheet h max', 'min(80dvh, 640)'],
        ['SP', 'sheet pad', '8 / 20 / 20'],
        ['Z', 'close action', '44 × 44'],
        ['HD', 'handle', '40 × 5'],
        ['P1', 'skipped pad block', '= card P1'],
        ['P2', 'skipped pad inline', '= card P2'],
        ['UN', 'undo window', '10 s'],
        ...rgRows(data),
      ]],
      cardRadius(),
      shadowTable('SHADOW-2', TOKENS.shadow2),
      typeTable(data),
    ],
  },
  {
    key: 'bets', dwg: 'UI-SCR-005', measure: 'bets', title: 'My bets',
    scope: 'Bet history: filter, tabs, cards on phones, one table panel from 768.',
    notes: [
      [1, 'Under 768 the history is cards. From 768 it is a table inside one glass panel.'],
      [2, 'RECORDED: the table panel is the TABLE variant, pad 8 / 12: the cells carry their own padding.'],
      [3, 'FIXED: bet title links are at least 24 tall (were 22) to meet the 24 × 24 target size.'],
      [4, 'Segmented filter and tabs: H 50.'],
      [5, 'FIXED: bet cards use P1 / P2.'],
      [6, 'Closing line (finished bets): one line CL, text-sm, muted, with a 24 info tip (44 hit area). On cards it sits in the card stack (gap 16) above What happened; in the table it is a full-width row under the bet row, top pad 0, no rule between the two.'],
    ],
    marks: [[1, 'phone', 'gap'], [2, 'tablet', 'panel'], [3, 'desktop', 'panel']],
    details: [{ label: 'DETAIL A · BET CARD (PHONE)', vp: 'phone' }],
    radii: CARD_RADII,
    keyVars: KV,
    tables: std([
      ['TP', 'table panel pad', '8 / 12 TABLE'], ['HS', 'segmented h', '50'], ['LK', 'title link h min', '24'],
      ['CL', 'closing line text', '14 = text-sm'], ['CG', 'closing line gap', '8 = space-2'], ['CT', 'closing line tip', '24 · hit 44'],
    ]),
  },
  {
    key: 'accounts', dwg: 'UI-SCR-006', measure: 'accounts', title: 'Accounts',
    scope: 'Bookmaker accounts: notice, section head and account cards (paper accounts, DEMO data).',
    notes: [
      [1, 'Account grid: one column under 1180, two columns on desktop, gap S2 = 16.'],
      [2, 'Account cards use P1 / P2 and R1 = 22.'],
      [3, 'Notices are inline panels: lead tile 36, pad 16, gap 12.'],
      [0, 'LIVE mode is locked. No real-money control is drawn.'],
    ],
    marks: [[1, 'desktop', 'panel'], [3, 'phone', 'gap']],
    details: [{ label: 'DETAIL A · ACCOUNT CARD (DESKTOP)', vp: 'desktop' }],
    radii: CARD_RADII,
    keyVars: KV,
    tables: std([['S3', 'card stack gap', '16 = space-4'], ['NL', 'notice lead', '36']]),
  },
  {
    key: 'performance', dwg: 'UI-SCR-007', measure: 'performance', title: 'Performance',
    scope: 'Results: notice, "Is there an edge?" panel, strategy cards (phones) or table (768 and up), evidence cards, chart panel.',
    notes: [
      [1, 'Strategy results: cards under 768, table panel from 768 (TABLE variant pad 8 / 12, RECORDED).'],
      [2, 'FIXED: result cards use P1 / P2.'],
      [3, 'Chart panel uses P1 / P2; the plot FILLs the panel width.'],
      [4, 'Edge panel and evidence cards use P1 / P2, R1 = 22, inner gap S3 = 16. Evidence grid: one column under 1180, two on desktop (min 26rem), gap S2 = 16, like the account grid.'],
      [5, 'Progress is the small meter (label T4 14, value T4, track FILL). Only strategies with finished bets get a card; the rest are one muted line.'],
      [0, 'Past results only. The verdict is a sign, never a promise of profit.'],
    ],
    marks: [[1, 'tablet', 'panel'], [2, 'phone', 'gap']],
    details: [
      { label: 'DETAIL A · RESULT CARD (PHONE)', vp: 'phone' },
      // The edge panel (measured as performance-edge) uses the same P1 / P2, R1 and S3 as DETAIL B.
      { label: 'DETAIL B · EVIDENCE CARD (DESKTOP)', el: (_d, M) => M.screens['performance-evidence']?.desktop?.detail ?? null },
    ],
    radii: CARD_RADII,
    keyVars: KV,
    tables: std([
      ['TP', 'table panel pad', '8 / 12 TABLE'],
      ['EG', 'evidence grid cols', '1 · 2 from 1180'],
      ['EC', 'evidence gap', '16 = space-4'],
    ]),
  },
  {
    key: 'live', dwg: 'UI-SCR-008', measure: 'live', title: 'Live',
    scope: 'Matches being watched: intro, section head and match cards with lineups.',
    notes: [
      [1, 'Match grid: one column under 1180, two on desktop, gap S2 = 16.'],
      [2, 'FIXED: match cards use P1 / P2. They were 20 / 16, then 20 from 480 and never 24, unlike the other cards.'],
      [3, 'Card stack gap S3 = 16.'],
      [4, 'Graduated glass (2026-12-14): a role-change row is a neutral raised surface, pad 12 / 12 / 12 / 16, with a 2 px rule on its inline start inset 12 top and bottom (amber only for a big role change). The lineup freshness hairline is 2 tall, up to 192 wide, 4 under its words.'],
      [5, 'Formations are Geist 500 with tabular figures at text-lg (Geist Mono was removed 2026-12-16: two typefaces only). The intro gets a full-width plate band only on a busy backdrop.'],
    ],
    marks: [[1, 'desktop', 'panel'], [2, 'tablet', 'panel']],
    details: [{ label: 'DETAIL A · MATCH CARD (DESKTOP)', vp: 'desktop' }],
    radii: CARD_RADII,
    keyVars: KV,
    tables: std([['S3', 'card stack gap', '16 = space-4']]),
  },
  {
    key: 'health', dwg: 'UI-SCR-009', measure: 'health', title: 'Health',
    scope: 'System health: status hero, provider and job sections, log panel.',
    notes: [
      [1, 'Hero is the PANEL variant: RP = 28, pad 20 on phones, 24 / 32 from 768, lead tile 56.'],
      [2, 'RECORDED: on tablet the long title plus the status chips do not fit 674 px, so the top bar wraps and H1t grows to about 200. Content-driven, not a spacing error.'],
      [3, 'Provider cards use P1 / P2, two columns from 768.'],
      [4, 'FIXED: the empty and error state tile follows radius = size × 0.3 (56 → 17).'],
      [5, 'Graduated glass (2026-12-14): overall status first, then The basics and Data feeds on a 5 / 7 grid from 1024 (column gap 24). The two section heads share one subgrid row, so both cards start on the same line. Section heads are the shared Section head (.f-section__head: title on the card inner edge, 12 to the card), not pills.'],
    ],
    marks: [[1, 'phone', 'gap'], [2, 'tablet', 'topbar']],
    details: [{ label: 'DETAIL A · STATUS HERO (DESKTOP)', vp: 'desktop' }],
    radii: [['RP', 28], ['R1', 22], ['RL', 17], ['R3', 16]],
    keyVars: KV,
    tables: std([['HP', 'hero pad p / t+d', '20 / 24·32'], ['HL', 'hero lead tile', '56']], [['RL', 'lead tile = 56 × 0.3', '17']]),
  },
  {
    key: 'help', dwg: 'UI-SCR-010', measure: 'help', title: 'Help',
    scope: 'How it works (four steps), how betting edge works, questions, safety note and the plain-words glossary.',
    notes: [
      [1, 'RECORDED: the four steps are the TILE variant, pad 20 at every width (like stat tiles).'],
      [2, 'Steps: one column on phones, two on tablet, four on desktop, gap S2 = 16.'],
      [3, 'How betting edge works, questions, safety and glossary panels use P1 / P2. Edge topics reuse the question disclosures; answer paragraphs 8 apart.'],
      [4, 'Graduated glass (2026-12-14): step numbers are Geist with tabular figures, text-faint. Each drawing spends amber on one signal element (run line, our bar, the yes mark, the check); strokes are 1.5. Section heads are the shared Section head (.f-section__head), not pills.'],
      [0, 'Plain words first, the trade word second.'],
    ],
    marks: [[1, 'desktop', 'panel'], [2, 'tablet', 'gap']],
    details: [{ label: 'DETAIL A · STEP TILE (DESKTOP)', vp: 'desktop' }],
    radii: CARD_RADII,
    keyVars: KV,
    tables: std([['ST', 'step tile pad', '20 TILE'], ['S3', 'tile stack gap', '12 = space-3']]),
  },
  {
    key: 'settings', dwg: 'UI-SCR-011', measure: 'settings', title: 'Settings orchard',
    scope: 'Search, the orchard list (phones) or two panes (tablet, desktop), and a leaf page.',
    notes: [
      [1, 'Phones: search, then the orchard list panel (pad 8, RP = 28). Tablet and desktop: two panes, list up to 16rem plus detail, gap 20.'],
      [2, 'RECORDED: settings rhythm is 20 (search, panel, panes). The orchard is a two-level tool, not a stack of sections.'],
      [3, 'FIXED: every icon tile uses radius = size × 0.3. Tiles of 34 to 60 had 10 to 18 with mixed ratios (44 tiles had 12 and 14, 56 tiles 16 and 18).'],
      [4, 'FIXED: pill shapes use the pill token (four raw 999 values).'],
      [5, 'RECORDED: the leaf title is 32, larger than section titles (24): it is the heading of the leaf page.'],
      [6, 'Graduated glass (2026-12-14): branch titles are text-xl at 560 (were 19 at 640). Icon tiles are neutral (text-muted on the hover surface, 1 px line); orchard colour stays only on the fruit glyph strokes. Section numbers are Geist tabular figures, text-faint, no fill. The found-by-search ring sits 12 outside the leaf (8 between leaves) on ::before, so the leaf keeps its box.'],
    ],
    marks: [[1, 'phone', 'panel'], [2, 'tablet', 'gap']],
    details: [
      { label: 'DETAIL A · ORCHARD LIST (PHONE)', vp: 'phone', opts: { maxScale: 0.5 } },
      { label: 'DETAIL B · LEAF (DESKTOP)', el: (_d, M) => M.screens['settings-leaf'].desktop.detail },
    ],
    radii: [['RP', 28], ['RT', 14], ['RS', 11], ['R4', 14]],
    keyVars: [['SG', 'settings gap 20'], ['LW', 'list ≤ 16rem'], ['RP', 'panel 28'], ['TR', 'tile r = size × 0.3'], ['LT', 'row tile 48'], ['R4', 'pill = h ÷ 2'], ['T1', 'touch 44']],
    tables: (data) => [
      shellTable(data),
      ['ORCHARD', [
        ['SG', 'settings gap', '20 = space-5'],
        ['LW', 'list pane w', '14rem to 16rem'],
        ['LP', 'list pad p / t+d', '8 / 12'],
        ['LT', 'row tile', '48'],
        ['NT', 'nav tile', '34'],
        ['ST', 'search tile', '36'],
        ['TR', 'tile-ratio', '0.3'],
      ]],
      radiusTable([
        ['RP', 'radius-xl (panel)', '28'],
        ['RT', 'row tile = 48 × TR', '14'],
        ['RS', 'search tile = 36 × TR', '11'],
        ['RN', 'nav tile = 34 × TR', '10'],
        ['R4', 'pill = h ÷ 2', 'radius-pill'],
      ]),
      shadowTable('SHADOW-2', TOKENS.shadow2),
      typeTable(data),
    ],
  },
  {
    key: 'update', dwg: 'UI-SCR-012', measure: 'update', title: 'New version pop-up',
    scope: 'Non-modal card that offers a newly deployed version: lead tile, title, one sentence, Later and Update now. One line while a skip can be undone.',
    float: true,
    notes: [
      [1, 'Non-modal dialog in a polite live region. Never takes the focus. Escape = Later.'],
      [2, 'Phones: edges NI = 16. UO = NB + NI + 16 = 100, so KO = 16 clears the bar (Picks: above the decide bar).'],
      [3, 'FIXED: tablet edge UE = GT = 24 (was the fluid gutter, about 23). Desktop UE = GD = 32.'],
      [4, 'Card pad P1 / P2. Gap S3 = 12 between lead, text and actions.'],
      [5, 'Lead tile Z1 = 44, radius Z1 × TR = 13.2, icon I1 = 22 centred: (Z1 − I1) ÷ 2 = 11.'],
      [6, 'Actions H = T1 = 44, R4 = 22, gap BG = 12. Phones FILL, from 768 HUG at the end.'],
      [7, 'Steps aside while a modal is open, a save runs or a skip can still be undone; back when the undo window closes.'],
      [0, 'RECORDED: lead tile top-aligned.'],
    ],
    marks: [[2, 'phone', 'detail'], [3, 'tablet', 'detail'], [1, 'desktop', 'detail']],
    planExtra: (S, d, { X, Y, ox, oy, W, H, vp }) => {
      const u = d.detail;
      if (!u) return;
      const right = X(u.x + u.w), bottom = Y(u.y + u.h);
      if (vp === 'phone') {
        S.dimV(bottom, Y(d.nav.y), ox - 12, X(u.x), X(d.nav.x), 'KO', { side: 'l' });
        S.dimV(bottom, oy + H, ox - 34, X(u.x), null, 'UO', { side: 'l' });
      } else {
        const mid = Y(u.y + u.h / 2);
        S.dimH(right, ox + W, mid, mid, mid, 'UE', { dy: -4 });
        S.dimV(bottom, oy + H, ox + W + 14, right, null, 'UE', { side: 'r' });
        S.dimH(X(u.x), right, Y(u.y) - 10, Y(u.y), Y(u.y), 'UW');
      }
    },
    details: [
      { label: 'DETAIL A · PHONE', vp: 'phone' },
      { label: 'DETAIL B · DESKTOP', vp: 'desktop' },
    ],
    layers: [
      { name: 'CANVAS', cls: 'inset', r: 0 },
      { name: 'PAGE · NO SCRIM', cls: 'phantom', r: 0, kids: [[14, 14, 172, 40], [14, 62, 172, 40]] },
      { name: 'GLASS CARD · R1', cls: 'obj2', r: 18 },
      { name: 'LEAD · TEXT SLOTS', cls: 'phantom', r: 18, kids: [[14, 14, 30, 30, 9, 'hug'], [52, 14, 134, 12], [52, 32, 134, 26]] },
      { name: 'ACTIONS · T1', cls: 'phantom', r: 18, kids: [[14, 104, 84, 24, 12, 'hug'], [104, 104, 84, 24, 12, 'hug']] },
    ],
    radii: [['R1', 22], ['R4', 22], ['RL', 13.2]],
    keyVars: [['UW', 'w min(440, 100% − 2·ue)'], ['UE', 'edge 32 d · 24 t'], ['UO', 'phone = nb + ni + 16'], ['P1 · P2', 'card pad'], ['Z1', 'lead 44'], ['T1', 'actions 44']],
    tables: (data, M) => {
      const { phone: P, tablet: T, desktop: D } = data;
      return [
        shellTable(data),
        ['POP-UP', [
          ['UW', 'w p/t/d', `${P.detail.w} / ${T.detail.w} / ${D.detail.w}`],
          ['UH', 'h p/t/d HUG', `${P.detail.h} / ${T.detail.h} / ${D.detail.h}`],
          ['UE', 'edge t / d', `${T.viewport[0] - T.detail.x - T.detail.w} / ${D.viewport[0] - D.detail.x - D.detail.w}`],
          ['UO', 'phone bottom = NB+NI+16', `${P.viewport[1] - P.detail.y - P.detail.h}`],
          ['KO', 'clear of bar', `${P.nav.y - P.detail.y - P.detail.h}`],
          ['P1', 'pad block p / t+d', `${P.detail.pad[0]} / ${D.detail.pad[0]}`],
          ['P2', 'pad inline p / t+d', `${P.detail.pad[1]} / ${D.detail.pad[1]}`],
          ['S3', 'row + column gap', `${P.detail.gap[0]} = space-3`],
          ['Z1', 'lead tile', '44'],
          ['I1', 'icon', '22'],
          ['T1', 'action h', '44 = touch-min'],
          ['BG', 'action gap', '12 = space-3'],
        ]],
        radiusTable([
          ['R1', 'radius-lg (card)', '22'],
          ['RL', 'lead = Z1 × TR', '13.2'],
          ['R4', 'pill = T1 ÷ 2', '22'],
        ]),
        shadowTable('SHADOW-2', TOKENS.shadow2),
        typeTable(data),
      ];
    },
  },
  {
    key: 'palette', dwg: 'UI-SCR-013', measure: 'palette', title: 'Command palette',
    scope: 'Search and go to (Cmd or Ctrl+K): pages, single settings and two look-and-feel choices over Home. Read-only: it never offers a bet action.',
    overlay: true,
    notes: [
      [1, 'Tablet and desktop: PT = 96, PW = 640, fixed PH = 480.'],
      [2, 'Phones: sheet form, edges NI = 16, PH 560, above the keyboard.'],
      [3, 'Head: icon 20, field T1 = 44, Close 44. Pad 12 / 12 / 12 / 20.'],
      [4, 'Option OH = 56, pad 8 / 12, gap 12, R3 = RP − 12 = 16.'],
      [5, 'Active: raised fill and a 2 px rule, no transition.'],
      [6, 'Help line only on pointer: fine. Keys 20 tall, Geist tabular.'],
      [7, 'In 220 LITE, bloom 120, out 140. Reduced: 120 ms fade.'],
      [0, 'Top bar trigger T1 = 44, gives back 8: H1 unchanged.'],
    ],
    marks: [[2, 'phone', 'detail'], [1, 'desktop', 'detail']],
    planExtra: (S, d, { X, Y, ox, oy, W, vp }) => {
      const u = d.detail;
      if (!u) return;
      if (vp === 'phone') {
        S.dimH(ox, X(u.x), Y(u.y + 30), Y(u.y + 30), Y(u.y + 30), 'NI', { dx: -2 });
      } else {
        S.dimV(oy, Y(u.y), X(u.x + u.w) + 14, null, X(u.x + u.w), 'PT', { side: 'r' });
        S.dimH(X(u.x), X(u.x + u.w), Y(u.y + u.h) + 12, Y(u.y + u.h), Y(u.y + u.h), 'PW', { below: true });
      }
    },
    details: [
      { label: 'DETAIL A · PALETTE (DESKTOP)', el: (d) => glassFree(d.desktop.detail), opts: { radiusCode: 'RP' } },
      { label: 'DETAIL B · SHEET FORM (PHONE)', el: (d) => glassFree(d.phone.detail), opts: { radiusCode: 'RP' } },
    ],
    layers: [
      { name: 'CANVAS · HOME', cls: 'inset', r: 0 },
      { name: 'SCRIM · BLUR 6', cls: 'phantom', r: 0 },
      { name: 'GLASS PANEL · RP', cls: 'obj2', r: 18 },
      { name: 'HEAD · FIELD · CLOSE', cls: 'phantom', r: 18, kids: [[14, 10, 140, 22, 0, 'slot'], [160, 10, 26, 22, 11, 'hug']] },
      { name: 'OPTIONS · OH 56', cls: 'phantom', r: 18, kids: [[10, 40, 180, 26, 8, 'hug'], [10, 70, 180, 26, 8, 'slot'], [10, 100, 180, 26, 8, 'slot']] },
    ],
    radii: [['RP', 28], ['R3', 16], ['RL', 10.8], ['R4', 22]],
    keyVars: [['PT', 'top 96 t/d'], ['PW', 'w min(640, fill)'], ['PH', 'h 480 t/d · 560 p'], ['NI', 'phone edge 16'], ['OH', 'option 56'], ['T1', 'field, close, trigger 44'], ['RP', 'panel 28']],
    tables: (data) => {
      const { phone: P, tablet: T, desktop: D } = data;
      const opt = (d) => d.detail?.kids.find((k) => /palette__list/.test(k.name));
      const head = (d) => d.detail?.kids.find((k) => /palette__head/.test(k.name));
      return [
        shellTable(data),
        ['PALETTE', [
          ['PW', 'w p/t/d', `${P.detail.w} / ${T.detail.w} / ${D.detail.w}`],
          ['PH', 'h p/t/d FIXED', `${P.detail.h} / ${T.detail.h} / ${D.detail.h}`],
          ['PT', 'top t / d', `${T.detail.y} / ${D.detail.y}`],
          ['NI', 'phone edges l / r / b', `${P.detail.x} / ${P.viewport[0] - P.detail.x - P.detail.w} / ${P.viewport[1] - P.detail.y - P.detail.h}`],
          ['HH', 'head h p / d', `${head(P)?.h ?? '[TBD]'} / ${head(D)?.h ?? '[TBD]'}`],
          ['LP', 'list pad d', `${opt(D)?.pad.join(' / ') ?? '[TBD]'}`],
          ['OH', 'option min h', '56'],
          ['OP', 'option pad · gap', '8 / 12 · 12'],
          ['ZL', 'lead tile', '36'],
          ['T1', 'field · close · trigger', '44 = touch-min'],
        ]],
        radiusTable([
          ['RP', 'radius-xl (panel)', '28'],
          ['R3', 'option = RP − 12', '16'],
          ['RL', 'lead = 36 × TR', '10.8'],
          ['R4', 'trigger pill = T1 ÷ 2', '22'],
        ]),
        shadowTable('SHADOW-2', TOKENS.shadow2),
        typeTable(data),
      ];
    },
  },
  {
    key: 'auth', dwg: 'UI-SCR-014', measure: 'auth', title: 'Sign-in screen',
    scope: 'The sign-in in its own style, not the inside of the app: a brand side (near black, the mark rebuilt at room size, the serif headline with the one hand-drawn stroke, one line of copy) and a solid form side with no card frame (Email and Password pills, the amber Sign in pill, Forgot your password, the paper mode note). Measured with a faked config and no click.',
    notes: [
      [1, 'Own style (2026-12-17): side by side from 960 wide and on phones held sideways (brand 1.12 fr, form 1 fr, brand sticky). Under 960 the brand side is a full-bleed top band. No glass, no card frame.'],
      [2, 'Brand pad BP 48 side by side, the gutter on phones (safe-top + 16 on top). Lockup to headline LH clamp(48, 12 cqh, 144), 40 on phones.'],
      [3, 'Headline TH: serif 400, 38 to 72, one stroke under "decide". Lede 16 under it. Two typefaces: serif for the name and titles, Geist for the rest.'],
      [4, 'Picture: baseline BL, the amber reading RW on it at 5/9 (as in the mark), ruler ticks, dot grid. Builds by 0.8 s, then RW drifts (9 s loop).'],
      [5, 'Form side: solid, content CW max 416. Fields and the solid amber Sign in pill 52 tall, field edge at 3:1, 16 between fields, 24 to the button.'],
      [6, 'Phones: band 112 (72 on later steps), 40 on a touch phone once a field had focus, until the step changes.'],
    ],
    marks: [[1, 'desktop', 'detail'], [2, 'phone', 'detail']],
    details: [
      { label: 'DETAIL A · FORM SIDE (DESKTOP)', el: (d) => d.desktop.detail, opts: { radiusCode: 'RB' } },
      { label: 'DETAIL B · BRAND BAND (PHONE)', el: (d) => d.phone.parts?.['.auth-brand'], opts: { backdrop: /auth-scene/ } },
    ],
    shadow: null,
    // The form side has no glass, so the plan walk draws it empty: draw its content column and the note.
    planExtra: (S, d, { X, Y }) => {
      const vh = d.viewport[1];
      for (const k of d.detail?.kids.filter((q) => q.depth === 1 && q.y < vh - 4) ?? []) {
        const h = Math.min(k.h, vh - k.y - 2);
        S.rect(X(k.x), Y(k.y), k.w * (X(1) - X(0)), h * (X(1) - X(0)), 0, 'slot');
        if (k.w * (X(1) - X(0)) > 70 && h * (X(1) - X(0)) > 12) S.text(X(k.x) + 4, Y(k.y) + 9, /note/.test(k.name) ? 'TEXT SLOT · NOTE' : 'FORM SLOT · FILL', 'slott', 'start');
      }
    },
    layers: [
      { name: 'FORM SIDE · SOLID', cls: 'inset', r: 0 },
      { name: 'BRAND SIDE · DOT GRID', cls: 'phantom', r: 0 },
      { name: 'BASELINE · RULER · READING', cls: 'obj2', r: 0, kids: [[14, 120, 172, 2, 0, 'slot'], [110, 60, 10, 60, 0, 'hug']] },
      { name: 'LOCKUP · HEADLINE · LEDE', cls: 'phantom', r: 0, kids: [[14, 12, 70, 14], [14, 34, 170, 40], [14, 82, 150, 16]] },
      { name: 'FIELDS · SIGN IN PILL', cls: 'phantom', r: 18, kids: [[14, 106, 172, 22, 11, 'hug']] },
    ],
    radii: [['RB', 26], ['RN', 16]],
    keyVars: [['BP', 'brand pad 48 · gutter'], ['LH', 'lockup gap 40 to 144'], ['TH', 'headline 38 to 72'], ['RW', 'reading 14×76 to 40×30cqh'], ['FH · T2', 'field and button 52'], ['FW', 'form max 416']],
    tables: (data) => {
      const { phone: P, tablet: T, desktop: D } = data;
      const brand = (d) => d.parts?.['.auth-brand'];
      const bk = (d, re) => brand(d)?.kids.find((k) => re.test(k.name));
      const kid = (d, re) => d.detail?.kids.find((k) => re.test(k.name));
      const gapB = (d, a, b) => {
        const x = bk(d, a), y = bk(d, b);
        return x && y ? px(y.y - (x.y + x.h)) : '[TBD]';
      };
      const size = (k) => (k ? `${Math.round(k.w)}×${Math.round(k.h)}` : '[TBD]');
      return [
        ['BRAND SIDE', [
          ['BW', 'brand w×h phone', size(brand(P))],
          ['BW', 'brand w×h desktop', size(brand(D))],
          ['BP', 'pad top·side p / d', [P, D].map((d) => (brand(d) ? `${px(brand(d).pad[0])}·${px(brand(d).pad[3])}` : '[TBD]')).join(' / ')],
          ['LH', 'lockup to h1 p/t/d', [P, T, D].map((d) => gapB(d, /auth-brand__lockup/, /auth-brand__title/)).join(' / ')],
          ['HL', 'h1 to lede', gapB(D, /auth-brand__title/, /auth-brand__lede/)],
          ['RW', 'reading w×h phone', size(bk(P, /auth-scene__tick/))],
          ['RW', 'reading w×h desktop', size(bk(D, /auth-scene__tick/))],
          ['BL', 'baseline h p / d', [P, D].map((d) => px(bk(d, /auth-scene__line/)?.h ?? 0)).join(' / ')],
        ]],
        ['FORM SIDE', [
          ['FW', 'form side w p / d', `${P.detail.w} / ${D.detail.w}`],
          ['FP', 'pad top·side p / d', [P, D].map((d) => `${px(d.detail.pad[0])}·${px(d.detail.pad[3])}`).join(' / ')],
          ['CW', 'content w p / d', [P, D].map((d) => px(kid(d, /auth-card__content/)?.w ?? 0)).join(' / ')],
          ['FH', 'field h', '52'],
          ['FS', 'field gap · to button', '16 · 24'],
          ['T2', 'button h', '52'],
          ['NT', 'form to note · pad', '32 · 16'],
        ]],
        radiusTable([
          ['RB', 'button and field pill = h ÷ 2', '26'],
          ['RN', 'notice, key box', '16'],
        ]),
        ['TYPE', [
          ['TH', 'headline p/t/d serif 400', `${P.h1.font} / ${T.h1.font} / ${D.h1.font}`],
          ['TW', 'wordmark serif 400', '36 (mark 24 × 1.5)'],
          ['TL', 'lede and copy Geist', '16'],
          ['TS', 'step title serif 3xl', '30 to 44'],
          ['T5', 'note Geist text-xs', '12'],
        ]],
      ];
    },
  },
  {
    key: 'people', dwg: 'UI-SCR-015', measure: 'people', title: 'People (administrator)',
    scope: 'The owner manages who can sign in: a searchable list with a status word on every row (Invited, Active, Turned off), Add person as a sheet (name and email, checked as you type), and one person with Rename in place, Send again, Turn off or on and Delete. Measured with made-up people and nothing written.',
    notes: [
      [1, 'List: one glass panel, pad 8. Each row is one link, min height 64, pad 12, 12 between the round picture (40), the name block and the status chip. The whole row is the target.'],
      [2, 'Phones (under 600): the chip drops under the name block, the chevron stays at the end.'],
      [3, 'Tools: search then the segmented filter (Everyone, Active, Invited, Turned off). Side by side from 768.'],
      [4, 'Add person is the bottom sheet (a centred card from 768): Name, Email address, a note and two buttons. Errors show under the field as you type, after the first visit.'],
      [5, 'Person: picture 56, the name with Rename (inline form, Save name and Cancel), the email, a status chip. Under it Manage: Send again, Turn off or on, Delete, one row each with one plain sentence.'],
      [6, 'Delete asks first, names the person and says what is kept (bets and the audit trail). Under 480 the action button sits under its sentence.'],
      [0, 'Hidden from everyone but the owner; the server refuses them as well.'],
    ],
    marks: [[1, 'desktop', 'detail'], [2, 'phone', 'detail']],
    details: [
      { label: 'DETAIL A · PEOPLE LIST (DESKTOP)', el: (d) => glassFree(d.desktop.detail), opts: { radiusCode: 'RP' } },
      { label: 'DETAIL B · PERSON (PHONE)', el: (_d, M) => glassFree(M.screens.person.phone.detail), opts: { radiusCode: 'R1' } },
    ],
    radii: CARD_RADII,
    keyVars: [...KV, ['AV', 'picture 40 · 56'], ['PR', 'row min 64']],
    tables: std([['PR', 'person row min h · pad', '64 · 12'], ['AV', 'round picture list · person', '40 · 56'], ['RG', 'row gap', '12 = space-3']]),
  },
];
