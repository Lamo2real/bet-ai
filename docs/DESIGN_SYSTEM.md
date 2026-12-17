# Design system

Status: **implemented** (Stage 1 web foundation, "Graduated glass" foundation 2026-12-14, ADR 0017). Code lives in `apps/web/src`. This page explains how the bet-ai interface looks and behaves, and the rules every screen follows.

**Direction: "Graduated glass".** A calm instrument at a night desk: dark graphite glass, one amber marker, and a hairline tick scale that measures every probability, price and amount of time left. The character is calm, exact, unhurried and honest about uncertainty. Orange is the amber cursor and means exactly two things: "our estimate" and "Accept bet". Everything else is graphite, white hairlines and words.

## 1. Principles

1. **Plain words first.** A 12-year-old must understand every screen. Jargon is allowed only second, next to a "?" that explains it (see `src/lib/glossary.ts`). One word per thing, everywhere: **paper** bets and paper money (never "pretend"), the **final price** (closing line only in a "?"), **picks** (never "inbox"), **Matches** for the live page, and the settings areas Money and safety, Picks and strategy, Accounts and alerts, Look and feel (`ORCHARD_TITLE`), joined as "Settings > Money and safety > Limits" (`settingsPath`).
2. **The AI suggests, you decide.** The two decision buttons (Accept bet, Don't bet) are the loudest things on any screen that has them. Nothing else uses the solid orange button shape. Chips and `primary` buttons (Review picks) use the quiet plate tint with an amber rim, never a solid fill or a glow.
3. **Never colour alone.** Every status has an icon and a word. Colour is only a second signal.
4. **Safe by default.** Dangerous actions ask first and say exactly what will happen. Paper mode and demo data are always visible in the top bar.
5. **Real glass, not fog, where it frames the work.** Chrome (sidebar, rail, bottom bar, settled sheets and dialogs, at most one hero card) bends what is behind it. List cards are LITE glass with a neutral rim. See section 4.
6. **Dark first.** The product is used at night during matches. One graphite base, one amber accent.
7. **Motion conveys state, never pressure.** Nothing pulses, counts up, celebrates or loops except loading. See section 8.

## 2. Tokens

All tokens are CSS custom properties in `src/styles/tokens.css`.

| Group | Tokens | Notes |
|---|---|---|
| Base | `--color-base` `#07080b`, `--color-base-raised` `#0e1014`, `--color-base-sunken` `#040506`, `--color-ink` `#15171c` | Graphite. `body` always has an explicit background. |
| Text | `--color-text` `#f4f5f7`, `--color-text-muted` `#b6bac4`, `--color-text-faint` `#878c98` | Muted reaches 4.5:1 on `--glass-tint-strong` over every preset (measured by `e2e/custom-background.spec.ts` on a near-white picture). Faint is for large or non-essential text only (3:1). |
| Accent | `--color-accent` `#ff5a1f`, `-hover`, `-pressed`, `-soft`, `-line` | Used only for: the our-estimate marker and fill, the Accept bet fill, the active nav icon, the selected option border, and the one signal stroke in Help illustrations. Text on orange uses `--color-text-on-accent` (about 6.5:1). |
| Status | `--color-positive`, `--color-negative`, `--color-warning`, `--color-info`, `--color-neutral` (+ `-soft`) | Always with an icon and a word (`StatusChip`). Info blue is for info status only, never for meters. |
| Surface scale | `--surface-press` 0.04, `--surface-hover` 0.06, `--surface-track` 0.08, `--surface-selected` 0.10 (white over glass), `--accent-track` (amber 0.18), `--plain-fill` `#c9ccd4`, `--confidence-fill`, `--skeleton-base`, `--skeleton-band`, `--inset-fill` (solid graphite 0.72 for controls inside glass), `--overlay-scrim` | Replaces raw `rgb(255 255 255 / x)` literals. A new white overlay picks the nearest step. |
| Lines | `--color-line` 0.10, `--color-line-strong` 0.20, `--hairline` | `--hairline` is one device pixel: 1 px at 1x, 0.5 px from 2 dppx. Hairlines are a border or an inset box-shadow, never a scaled element, so they stay crisp. Rulers and ticks are drawn with repeating gradients at whole pixels. |
| Glass | `--glass-tint-clear`, `--glass-tint`, `--glass-tint-strong`, `--glass-tint-floor` (0.58), `--glass-tint-money` (0.66), `--glass-solid`, `--glass-rim`, `--glass-rim-soft`, `--glass-hover`, `--plate-tint`, `--backdrop-dim` and `--backdrop-vignette` (the darkening layer and corner vignette over the backdrop) | `--glass-glow` and `--shadow-accent` are gone: no orange glows and no blue inner glow. |
| Type | `--text-2xs` to `--text-4xl`; weights `--weight-regular` 420, `--weight-medium` 540, `--weight-semibold` 600, `--weight-figure` 500 | `--weight-heavy` is retired and deleted. |
| Tracking | `--tracking-display` -0.02em, `--tracking-heading` -0.015em, `--tracking-eyebrow` 0.02em | |
| Space | `--space-1` (4 px) to `--space-16`, `--gutter` (fluid) | Strict 4 px grid. Page spine: 24 below the header, 32 between sections, 12 from a section title to its card. |
| Card padding | `--card-pad-block`, `--card-pad-inline` | 20 / 16 under 480 px, 20 / 20 from 480, 24 / 24 from 768. |
| Radius | `--radius-xs` 8 to `--radius-xl` 28, `--radius-pill`, `--radius-navbar` 26, `--tile-ratio` 0.3, `--meter-radius` 3 | Cards 22, panels 28, navbar 26, chips pill, meter track 3 (6 px track, `--meter-track`), tick marker 1. Nested radii are always R minus the inset. Sheet handle 36 x 4 at radius 2. |
| Shadow | `--shadow-1` to `--shadow-3` | Always an offset plus a soft blur. No coloured shadows. |
| Layers | `--z-background` 0 up to `--z-skip` 100 | Background, content, top bar, nav, popover, sheet, dialog, toast, tooltip, skip link. |
| Motion | Easing, duration, distance and stagger tokens | See section 8. |
| Sizes | `--touch-min` 44 px, `--touch-comfy` 48 px, `--bottom-nav-h` 72 (`--nav-tab-h` plus 8 above and below), `--rail-w`, `--sidebar-w`, `--nav-inset` 16, `--nav-tab-h` 56, `--nav-tab-icon` 20, icons `--icon-sm` 12, `--icon-md` 16, `--icon-lg` 20 | Targets are 24 px at least; every primary action on touch is 44 px; the accept sheet buttons are 56 px on phones. |

`prefers-contrast: more` thickens the tints, raises muted and faint text and strengthens every line and surface step.

**Text size setting.** `html[data-text-scale]` is `100`, `115` or `130`. It sets the root font size, and every size in the app is in `rem`, so the whole interface grows. `prefers-contrast: more` thickens tints and lines.

**Dimensional drawings.** `docs/design/dimensional/` holds a measured drawing of every main screen and a motion film of each. Design new UI on those sheets first and check changes against them; after a layout change, re-measure and rebuild the sheets (see the README there).

## 3. Typography

The app uses exactly **two typefaces**, both self-hosted through Vite (no font CDN, CSP `font-src 'self'` unchanged), with `font-display: swap` and `font-synthesis: none` on `:root`, so the browser never fakes a bold serif or a slanted Geist.

- **Instrument Serif** (`--font-display`, weights 400 roman and 400 italic; latin 21.0 KB and 22.1 KB, plus latin-ext for accented letters such as å, ä and ö, which the browser loads only when a page uses them) is the voice: the bet-ai wordmark, the sign-in headline, other sign-in titles, every page title (`.topbar__title`), sheet and dialog titles, and the What's new title. The same voice runs from sign-in into the app; body, figures and controls stay Geist. Serif settings come from `--weight-display` (400), `--tracking-display-serif` (-0.01em) and `--leading-display` (1.1). Never for numbers, controls, or anything smaller than `--text-xl`. A metric fallback face (`Instrument Serif Fallback`, local Georgia at `size-adjust` 75.65 percent, `ascent-override` 130.87 percent, `descent-override` 40.98 percent, measured with fontTools from the latin 400 file) keeps the headline from jumping when the font arrives. It is the one allowed third name in the built CSS: it only draws while the serif loads, or if the serif fails to load.
- **Geist Variable** (`--font-sans`, via `@fontsource-variable/geist`) is everything else: body, labels, buttons, chips, tabs, badges, and every figure.
- **Figures and codes** use `--font-figure` (an alias of `--font-sans`) with `font-variant-numeric: var(--numeric-figure)` (`tabular-nums`). Geist Mono was removed on 2026-12-16. Geist has tabular figures but no slashed zero, so `slashed-zero` and the old body `ss01` / `cv11` settings were dropped (they did nothing).
- **Page title:** Instrument Serif 400 at `--text-3xl` (see above). `.display` (`--text-4xl`) is Geist 600.
- **Sign-in headline:** Instrument Serif 400 at `clamp(2.375rem, 1.2rem + 3.6vw, 4.5rem)` (38 px on phones, 72 px at 1440 wide), leading 1.04, tracking -0.01em, at most 13 em wide, on the brand side of the sign-in (since 2026-12-17, see "Sign-in style" below). Other sign-in titles use `--text-3xl` on the form side.
- **h2 and section titles:** `--text-xl`, 560, -0.015em (`.f-section__title`, `--weight-heading`). **Card titles:** `--text-lg`, 540. **Body:** 420 at line height 1.55, measure about 65ch. `em` in body text stays upright Geist at 540.
- **Figures** (odds, stakes, EUR, percentages, counts) use `.figure`: Geist with tabular figures, weight 500, right-aligned in columns. Size carries the hierarchy, not weight. The one exception is the headline odds on a pick (600). `.tabular` gives tabular figures inside sans text.
- A guard test (`src/styles/fonts.test.ts`) fails on any mono face or `--font-mono`, on any `font-family` other than the three font tokens, on a `font:` shorthand other than `inherit` and on an inline `fontFamily`. After `vite build`, `scripts/check-font-families.mjs` (part of `npm run build`, and a step in `web-ci.yml`) fails unless the built CSS declares exactly the two families plus the local fallback, fails when any `font-family` rule or `--font-*` token does not use a token or start with one of the two families, and fails when there is no build.

**Fonts and licences.** The licence text ships inside each npm package (`LICENSE`).

| Family | Package | Version | Licence | Copyright |
|---|---|---|---|---|
| Instrument Serif | `@fontsource/instrument-serif` | 5.3.1 | SIL Open Font License 1.1 | Copyright 2022 The Instrument Serif Project Authors |
| Geist | `@fontsource-variable/geist` | 5.3.0 | SIL Open Font License 1.1 | Copyright 2024 The Geist Project Authors (Vercel) |

**The hand-drawn stroke.** One accent-colour swash under the word "decide" in the sign-in headline. It is the only underline drawn this way in the app and appears on that screen only. Decorative (`aria-hidden`), the word itself stays plain `--color-text`. It draws in once per page load (later steps show it still) over `--dur-draw` (560 ms) after `--dur-base`, never on hover or focus, and is still (fully drawn) under reduced motion. Thicker and without its taper under `prefers-contrast: more`, `CanvasText` in forced colours.

**Accent glow.** `.btn--glow` (`--glow-accent`, `-hover`, `-pressed`) is not used on the sign-in any more (2026-12-17). The sign-in buttons are solid amber with dark text instead (see "Sign-in style").

**Sign-in style (2026-12-17).** The sign-in is its own place, not the inside of the app: no glass and no card frame. From 960 px wide (and on phones held sideways) a near-black brand side (`--color-base`) holds the lockup, the serif headline and the mark rebuilt large: a white baseline across the side, the amber reading standing on it at 5/9 (as in the mark), ruler ticks every 24 and 120 px and a faint 24 px dot grid. The form side is solid `--color-base-raised`, content at most 26rem. Under 960 px the brand side is a full-bleed top band and the form follows. The picture builds once per page load (line, then the reading rising, all done by 0.8 s), never again on later steps. After that the amber reading drifts slowly (`auth-drift`, a 9 s `scaleY` breath from 1 to 0.84, composite only) on every step; it is paused while the tab is hidden and still under reduced motion. On a touch phone the band folds (over `--dur-base`) once a field on the step has had focus, so the form stays above the keyboard, and it stays folded until the step changes: it never unfolds when a button takes the focus, so a tap lands where the button was when the finger went down. The Sign in, Save and Try again buttons are solid `--color-accent` with `--color-text-on-accent` (6.31:1): the one solid amber control outside a bet decision, allowed because nothing on these screens is a bet.

**Pill field (sign-in).** 52 px high, `--radius-pill`, `--color-base` fill on the solid form side, a 1 px edge `#686c74` (3:1 against the form side, WCAG 1.4.11), label above in Geist `--text-sm` 540, a 44 px Show button with the word, the `--color-focus` ring, and errors as a `--color-negative` border plus linked text.

- **Eyebrow** (`.eyebrow`): sentence case, `--text-xs`, 540, faint, normal tracking, no dot. Never repeats the page title.
- **Uppercase** only on the PAPER and DEMO chips (`Chip caps`, Geist text-xs at 0.02em). Everything else is sentence case.
- Icons: lucide at stroke 1.5, 20 px in navigation (12 gap), 16 px inline (8 gap), 12 px only inside text-xs chips. Optically centre against the cap height.

## 4. Liquid glass

Component: `src/components/glass/LiquidGlass.tsx`. Variants: `panel`, `card`, `pill`, `navbar`. Tints: `clear`, `regular`, `strong` (default for panel and card, use it behind body text).

### 4.1 Recipe (FULL mode, Chromium)

1. **Measure** the element with a `ResizeObserver`. Sizes are rounded to 2 px so small reflows reuse the cache.
2. **Build an edge lens map** (`displacement.ts`, pure and unit tested):
   - Signed distance to the rounded rectangle (`roundedRectSdf`).
   - Inside a bezel band along the edge, the surface curves like the rim of a thick lens. Bend strength follows `lensProfile(t) = 1 - sqrt(1 - (1 - t)^2)` where `t` is the depth into the bezel (0 at the rim, 1 at the flat centre). Strong at the rim, zero with zero slope at the centre, so there is no visible seam.
   - Direction: along the edge normal, pointing inward. The rim shows the backdrop from deeper inside the panel, which reads as the backdrop wrapping over a thick edge.
   - Encoded as `R = 128 + x * 127`, `G = 128 + y * 127`, B unused, A opaque.
3. **Draw the map** on a canvas (`displacementMap.ts`) and cache the PNG data URL by size, radius and bezel (LRU, 48 entries). Maps larger than 640 px are built smaller and stretched by `feImage` (the map is smooth, so this is invisible).
4. **SVG filter** with a unique id from `useId()`:
   - `feImage` (the map) then three `feDisplacementMap` passes on `SourceGraphic` with scales `s * (1 + d)`, `s`, `s * (1 - d)`.
   - Each pass keeps one colour channel (`feColorMatrix`), and the three are recombined with `feBlend mode="screen"`. Red bends a little more than blue: that is the slight chromatic split at the rim.
5. **Apply** as `backdrop-filter: url(#id) blur(1.5px) saturate(1.6)` inline on the `.lg__refract` layer under the content. A surface that may refract runs no backdrop filter itself (a filtering parent would hide the page from its layers): it carries `.lg__refract` (bottom) and `.lg__lite` (blur, top).
6. **Body:** 1 px lit rim (inset highlight top and left, softer bottom and right), a neutral gradient hairline drawn with a masked `::after` (white 0.42 to 0.02 at 140 degrees, no warm return) and an outer offset shadow. No inner glow.

### 4.2 Tuning (`GLASS_RECIPES`)

| Variant | Radius | Bezel | Scale | Dispersion | Blur |
|---|---|---|---|---|---|
| panel | 28 | 52 | 130 | 0.08 | 1.5 |
| card | 22 | 38 | 100 | 0.08 | 1.5 |
| navbar | 26 | 24 | 70 | 0 | 10 |
| pill | half height | 16 | 40 | 0.10 | 1 |

- **Scale** is the strength of the bend in px. More scale, more lens. Above about 160 the rim starts to tear.
- **Bezel** is how wide the curved rim is. It is clamped to half the short side, so small elements still work.
- **Dispersion** is the chromatic split. Keep it at 0.12 or less, or text behind the rim becomes rainbow noise.
- **Blur** stays small. The bend is the glass; blur only softens it.
- `strength` prop multiplies the scale for one element.
- Never animate scale, bezel or the element size of a refracting panel. Moving content behind static glass is fine and looks best.

### 4.3 Modes

| Setting | What renders |
|---|---|
| FULL | Refraction in Chromium (Chrome, Edge, Opera, Brave, Arc, Samsung Internet). Detected with `navigator.userAgentData.brands` or `Chrome/` in the user agent, excluding Firefox and iOS browsers. Elsewhere it falls back to LITE. |
| LITE | `blur(18px) saturate(1.6)` with the same rim and tint. |
| OFF | Solid translucent panel (`--glass-solid`), no backdrop work at all. |

`prefers-reduced-transparency: reduce` forces FULL down to LITE. The effective mode is on `html[data-glass]` and on each panel as `data-glass-render` (`refract`, `full` when allowed but not refracting right now, `lite`, `off`), with its policy in `data-refract`.

### 4.3.1 Where refraction runs (`refract` prop, budget)

| `refract` | Default for | Behaviour |
|---|---|---|
| `always` | `panel`, `navbar` | Chrome: sidebar, rail, bottom bar, settled sheets and dialogs. |
| `in-view` | (opt in) | At most one hero card per screen. Refracts only while 60% or more of it is visible (or, for a surface taller than the screen, while it fills 60% of the screen) and the page is not scrolling (`html[data-scrolling]`, set by one passive listener and cleared 120 ms after the last scroll). On Picks the hero is the most visible card (`useMostVisibleCard` in `stickyBar.ts`), handed over only while the page is at rest, and only on fine pointers: on a 390 px phone a refracting card on screen doubled the scroll frame cost (p95 16.8 ms to 33 ms at 4x CPU throttle). It also stays LITE while a sheet or dialog is on screen (`useModalOverlayFlag`, held by `BottomSheet` and `ConfirmDialog` from the commit that mounts them until they unmount): under the scrim the bend cannot be seen, and refracting under the accept sheet cost 33 to 50 ms frames through its entrance and the first 400 ms after it settled. |
| `never` | `card`, `pill` | LITE body with the neutral rim and the pointer rim. Every list card. |

- **Budget:** at most 4 surfaces refract at once (`refractBudget.ts`, a module-level counter). Settled overlays outrank chrome, chrome outranks in-view content; past the cap a surface renders LITE until a slot frees. Running refraction on 20 repeated pick cards was where the measured frame loss came from (14 to 43 dropped frames per 1.5 s at 4x CPU throttle).
- **Glass settles** (`settling` prop): a moving surface renders LITE (blur only). Once it is at rest the LITE layer fades out over `--dur-bloom` (120 ms) above the refraction, like a lens coming into focus. The filter never runs during a transform. Back to LITE is instant. While settling, the LITE blur sits on the surface itself (`data-glass-settling`), not on its `.lg__lite` layer: the entrance animates the surface's opacity, and in Chromium a parent with opacity below 1 is a backdrop root, so a child layer would blur nothing and the page would show sharp behind the stake and odds. Once at rest the same blur moves to the layer (no visible change) and the bloom runs. `paper-flow.spec.ts` samples the accept sheet half way through its entrance to keep this true.
- **Pointer rim:** on fine pointers (`(hover: hover) and (pointer: fine)`) one document `pointermove` listener, throttled to one frame, writes `--lx` and `--ly` on the `.lg` surface under the pointer; a soft highlight follows the pointer along the 1 px rim (`.lg::before`, 140 ms opacity). Off for touch and under reduced motion. It replaces the fixed light that made 20 cards look identically lit.
- **Press depth** (`interactive`): sinks 1 px, the shadow drops to `--shadow-1` and the rim dims to 0.7 over 80 ms, then releases over 140 ms. Never a scale on glass.
- **Tint floor:** while refracting, `strong` never goes below `--glass-tint-floor` (0.58). Bet path surfaces pass `tintFloor="money"` (`--glass-tint-money`, 0.66): the accept sheet and money dialogs. `ConfirmDialog tone="accept"` does it by default.

### 4.4 Contrast

Text never sits on the bare backdrop. The tint is the element background, which paints over the bent backdrop. Refracting panels use a lighter tint than LITE panels because the bend already breaks up busy detail, but body text always sits on at least `--glass-tint`. The background dim setting adds a second safety layer.

**Plate bands.** Text that sits on the bare backdrop gets a full-width band (`.plate-band`: `--plate-tint`, `--radius-lg`, a 1 px inset line, 12 block padding; the inline padding is the element's own, so a `Section` head keeps `--card-pad-inline` and its title stays on the card's inner edge on a busy backdrop too), never a shrink-wrapped pill. The tint, line and blur are painted on a `::before` layer (the top bar uses `::after`, as its `::before` is the scroll-depth fill), never on the element: `backdrop-filter` on the element would make it a backdrop root, and glass inside it (the notifications panel, a popover) could then blur only the band and show the page text through. The band is on only while the backdrop is busy. `Background` sets `html[data-backdrop]` from what is really on screen (`components/background/busyness.ts`): `calm` for the default preset ("Night lines", key STRIPES) and for a saved custom picture that is not on this device (the default shows), `busy` for every other preset, a chosen colour (it may be light) and every custom picture. The band never sets `display`, so a grid head stays a grid. The top bar and every `Section` head (`features/common/Page.tsx`) use it: one band as wide as the page, not a pill under the title. On the calm default, text sits directly on the backdrop (it must pass AA as measured). `.plate-band--always` opts in regardless. The band alone is solid enough for muted text to reach 4.5:1 and a page title 3:1 on a pure white picture. The older per-class plate list ("Legacy text plates") is gone: every text on the backdrop now uses `.plate-band`. The My bets intro (`.bets-intro`) is full text colour with a band on a busy backdrop. `Tabs` wraps its list in `.tabs__bar.plate-band` (the band sits on the wrapper, not on the scrolling list, where it would scroll away with the tabs; no block padding, so the selected underline sits on the band's lower edge; on the band the list's own hairline is transparent and the band's inset 1 px line marks the edge, because the hairline would run straight through the rounded lower corners). `Breadcrumbs` carries `.plate-band` itself, and the Settings tree and drill heads carry it too (the old self-blurred plates on `.st-tree__head`, `.st-drill__head` and the crumbs are gone). On the calm default the inactive tabs (muted) measure 5.7:1 or more and the intro 13.9:1 at 390, 834 and 1440 px; on busy pictures `e2e/custom-background.spec.ts` measures the eyebrow, the intro and the inactive tabs at 4.5:1 or more.

**Scrim.** Sheets and dialogs sit over `--overlay-scrim` (`rgb(2 3 6 / 0.72)`) with a single 6 px blur, so no text ghosts through behind the stake and odds. Controls inside glass (DON'T BET, chips) use a solid `--inset-fill` instead of their own backdrop filter.

**Measured.** `e2e/custom-background.spec.ts` uploads a near-white picture and a black and white checkerboard at the default dim of 30, hides the letters, screenshots each text box and checks the real text colour against the pixels behind it (4.5:1, 3:1 for the page title).

## 5. Backgrounds

Component: `src/components/background/`. A fixed full-screen layer behind the app (`aria-hidden`). Each preset is drawn once per viewport size on a canvas (seeded, so it does not change between reloads), never animated.

| Preset | What it is |
|---|---|
| STRIPES ("Night lines", the default) | A calm graphite field: the seeded diagonal beams at half their old strength with no colour cast, fading to graphite at the bottom, under a drafting grid (a 1 device pixel line every 40 px and a 4 px tick every 4 px along each horizontal line, all at 3% white, `drawTickGrid`). Calm: text may sit straight on it. The key stays STRIPES for the API and saved settings. |
| CITY | Three layers of skyline with lit windows, a road with red tail lights and white head lights, wet road reflections. |
| SILK | Overlapping flowing folds in blue, violet and a touch of orange, with a vignette. |
| EMBER | Warm sparks and soft bokeh rising from a glowing bottom corner. |
| CODE | Dim syntax-coloured lines of an original snippet (fictional data), with line numbers. |
| CUSTOM | The user's own picture, `object-fit: cover`. |
| COLOR | One to three user-chosen colours (flat or linear gradient), saved on the device. Bright colours are auto-darkened like bright pictures. |

- **Dim:** `appearance.backgroundDim` (0 to 80, default 30) is a dark layer over any backdrop. For a custom picture the average and 95th percentile brightness are measured when it is saved (`luminance.ts`, 96 px canvas sample) and the darkening is raised automatically for bright pictures (a near-white picture gets about 70%). The Look & Feel slider says "Auto-adjusted for a bright picture" and has "Use my setting instead" (the choice is kept on this device).
- **Custom picture:** `saveCustomBackground(file)` checks it is an image and at most 15 MB, downscales it to 3840 px on the long edge with a canvas, and stores the Blob in IndexedDB under `bg-custom` (via idb-keyval). It never leaves the device. `clearCustomBackground()` removes it. Errors are plain sentences (`BackgroundImageError`). If CUSTOM is chosen but no picture is stored (another browser, cleared data), Night lines (STRIPES) shows and a one-time notice with a "Choose a picture" button explains why. The picker says "Your picture is saved on this device only".

## 6. Navigation per breakpoint

| Width | Navigation | Notes |
|---|---|---|
| Under 768 px (phones), and phone landscape (touch, under 500 tall) | Floating glass tab bar, icons only: Home, Picks (badge with picks waiting), Bets, Matches, More | No sidebar at all. No visible labels: each tab keeps its word as hidden text for screen readers and Voice Control. 48 px tabs, 24 px icons, bar padding 6, 60 tall, at most 448 wide, above the home indicator (`env(safe-area-inset-bottom)`). The current tab shows a pill, a heavier stroke and the accent colour. The bar uses `--glass-tint-chrome` and no colour split, so text under it cannot be read. More opens a glass bottom sheet: Search, Accounts, Results, Settings, System health, Help, with Sign out pinned in the sheet footer. The badge sits 4 px inside the icon's end edge and 8 px above it. |
| 768 to 1179 px (tablets) | Compact glass rail on the left | Icon with a short label under it, all 9 pages. |
| 1180 px and up (desktops) | Glass sidebar with sections Today, Money, System | Full labels; the picks count is quiet tabular figures after the label ("Picks 19"). |

Icons: lucide at stroke 1.5, 20 px in navigation (`--nav-tab-icon`), 12 apart from the label in the sidebar, 4 above it in the bar and rail. Matches (`/live`) is a clock (stopwatch) glyph. The active item is one pill per track (`.nav-pill`, a `SlidingIndicator`) that glides from the old item to the new one (translateY in the sidebar and rail, translateX in the bar, 220 ms `--ease-standard`); `aria-current="page"` is its only source of truth. The active icon changes colour (amber) only, with no nudge. Under reduced motion there is no pill and the per-item fill swaps instantly. Group labels are sentence case, text-xs, 540, `--color-text-faint`, no tracking and no dot. Badges on the bar and rail are the neutral `Badge` inside the icon corner on the 4 px grid, showing "9+" above nine; the spoken label has the full count. The brand mark (section 11) links home as "bet-ai, Home": the 16 px lockup in the sidebar on a 44 px link with the tag line under it, the 24 px mark alone in the rail on a 44 × 44 link, 8 px from its start edge rather than centred (8.5 px), so the 3 px modules land on whole pixels. The bar has no mark. The sidebar, rail and bar keep FULL refraction and the pointer rim.

Breakpoints are in `src/app/breakpoints.ts` (shared with the Playwright helpers) and read by `src/app/useViewport.ts`. The top bar is one row on the page spine: the page title (text-3xl, 600, -0.02em) on the left with an eyebrow line above it only when the eyebrow adds something (no page has one today; the line keeps its height empty, so the bar has one shape on every page), and a fixed right column with the safety chips, the search trigger (tablet and desktop, 6.2) and the bell, aligned on the last baseline (only the chip row takes part in baseline alignment; the 44 px bell is centred on the 28 px chips with -8 block margins, so it never sets the row height and the chip text sits on the title's baseline, measured equal at 768, 1024 and 1440), 24 above the content. Chips: **Betting stopped** (only when the global stop is on; its tooltip names Settings > Money and safety > Emergency stop), **Paper mode**, **Demo data** (`ModeStatusChips` with `tips`): each is the face of a small button with a tooltip in plain words. Tooltips and InfoTips keep 12 px inside the viewport (`useKeepInViewport`, `--bubble-shift`). Their slot is reserved from the first paint with neutral "Checking" chips of the same width (`.mode-chips__slot--mode`, `--data`), never an empty slot. Then the notifications bell with the neutral badge ("99+"); the bell is named by its content, a hidden "Notifications," plus the badge's spoken count ("Notifications, 21 unread"), never an `aria-label`, so the visible "9+" stays part of the name (WCAG 2.5.3). Unread notifications get a 6 px amber dot and "Unread:" for screen readers, never an orange fill. The notifications panel enters 8 px toward the bell over 220 ms and leaves over 140 ms (`usePresence`). On phones the chips and bell are the first row and the title the second. From 768 px the bar is sticky: over the first 80 px of scroll an opaque graphite fill, a hairline and `--shadow-1` fade on (`.scroll-depth`, a scroll timeline; static fill without scroll timelines or under reduced motion), and `scroll-padding-block-start` follows its measured height (`--topbar-h`) so keyboard focus never lands under it. On a busy backdrop the whole bar sits on one full-width plate band.

Landmarks: one `nav` named "Main", one `header`, one `main#main`. A "Skip to content" link appears on first Tab. On phones the navbar comes last in the DOM (it is fixed to the bottom of the window), so Tab goes skip link, top bar, page, navbar. Navigation names and page titles agree: Results, System health.

When the API cannot be reached the top bar shows a "Mode unknown (offline)" chip in place of the Paper mode and Demo data chips. Counts are never shown as zero on an error screen.

### 6.1 Home: the desk at a glance

`src/pages/overview`. No greeting. The lead is the local date and when prices were last checked ("Monday 14 December. Prices checked 2 min ago.", from the newest price feed, in the person's time zone), the two-sentence status as the headline (text-2xl, 560) and Review picks as plain glass (no amber rim, no glow). From 1024 px the desk is a 12 column grid with a 24 gutter: the picks waiting in 8 columns and the money in the 4 on the right. The reading order (DOM, keyboard, screen readers) is the same on every width: money, then picks waiting. On phones and tablets that is also the order on screen, so the money figure is in the first viewport on a 390 x 844 phone. Data feeds are not listed on Home: when every configured feed works, one plate-band line under the desk says so ("All 3 data feeds are working.") with a System health link; when one is degraded or down, a warning `Notice` with a System health button sits under the practice note instead. Feeds that are not set up are never mentioned on Home. Accessibility review (WCAG 1.3.2 and 2.4.3): from 1024 the first stop is the money column on the right, before the picks on the left. This is kept on purpose: money is a three to four line summary that frames the list, each region is a labelled section with its own heading, so the order is meaningful and predictable, and the next Tab stop after money is the first pick. Changing the DOM order per width would give phone and desktop users two different orders for the same page. Each pick row says how long it stays open ("Open for 29 min", "Closes in under a minute"); once the time has passed the row stays in place at 60% opacity with a 12 px clock and "Ran out of time" until the next refetch removes it. Each pick row shows the headline odds (Geist 600 tabular, the one 600 figure) over a mini `PriceScale` (our estimate amber, the price neutral, the gap in words), with a small legend under the list; rows stagger in on the first data arrival only. Money facts are a compact `dl`: paper money (with an InfoTip), in open bets, profit or loss (with a `StatusChip`: icon and Up, Down or Even) and ROI ("Too early to tell" in words below the threshold). Figures are Geist 500 tabular and change only through `TickFigure` (changed characters roll 4 px, landing on the exact server string; reduced motion: no roll). No count-up and no win effect. On phones the paper and demo notes fold into one line ("Paper mode with made-up data. No real money.") with a disclosure; from 768 px both notes show in full, as `Notice tone="neutral"` (a graphite icon tile; info blue is kept for info status only). Loading placeholders keep the final labels and the row shapes, so nothing shifts when data arrives. Section heads (`Section`) are one 44 px band: the title on the card's inner padding edge, the action on the right, 12 above the card.

### 6.2 Command palette (Cmd or Ctrl+K)

`src/app/palette`. One place to search and go: every page (Home, Picks, Matches, My bets, Accounts, Results, Settings, System health, Help), single settings through the Settings search index (`searchLeaves` in `components/settings/tree`, the same ranking as the Settings search box; it opens the setting's page with the leaf highlighted, the value is changed there with the usual checks), and two look-and-feel choices that already exist in Settings: Motion (like my device, reduced, full) and Glass effect (full, lite, off). Only the choices that are not current are offered ("Motion: reduced"); choosing one saves it like the Settings page does, with a "Saved" toast and Undo. `PREFERENCE_PATHS` is the whole list of values it may write (`appearance.motion`, `appearance.glass`). It never offers ACCEPT BET, DON'T BET, a stake change, the stop switch or anything that places, skips or changes a bet. The stop switch is left out of the settings results too (any leaf with control type `stop`), because opening it focuses the switch, one Enter away from turning it on. A unit test and the e2e suite check this for bet and stop words. There is no theme toggle because the app has one theme.

- Open: the top bar trigger on tablet (icon and the shortcut, "Search" for screen readers) and desktop (icon, "Search" and the shortcut), a 44 px pill centred on the chips with -8 block margins like the bell, so the bar keeps its height (measured: 118 / 97 / 102 before and after). Shortcut: Cmd+K on Mac, iPhone and iPad, Ctrl+K elsewhere (shown as "⌘K" or "Ctrl K", `aria-keyshortcuts`), and "/" when focus is not in a text field. A text field, text area, select or contenteditable keeps Cmd+K, Ctrl+K and "/" for the browser and text editing, and the shortcut never opens the palette over another modal (the ACCEPT BET sheet, a confirmation or the More sheet). Cmd or Ctrl+K again closes it. Phones: Search is the first row of the More sheet.
- Pattern: `role="dialog"` with `aria-modal`, a visually hidden title "Search and go to", an input with `role="combobox"`, `aria-controls` and `aria-activedescendant` over a `listbox` of `group`s ("Pages", "Look and feel", "Settings") and `option`s. Focus moves into the field at once (people type straight after the shortcut) and stays there; the arrow keys move the active option and wrap, Page Up and Page Down jump 5, Enter opens it, Escape closes. Tab moves only between the field and Close. Focus goes back as the exit starts: to the trigger, to what had focus when the shortcut was pressed, or to More on phones. After a setting is chosen it goes to the main region instead, and the Settings page then focuses the chosen setting, so a quick second Enter never reopens the palette. A polite status says how many results there are; with none, the palette says so and suggests words.
- Layout (UI-SCR-013): tablet and desktop, a glass panel 96 below the top, 640 wide at most, a fixed 480 tall so it never jumps while the results change. Head pad 12 / 12 / 12 / 20 with a 20 px icon, a 44 px field at text-lg and a 44 px Close; a 2 px `--color-focus` rule under the head when the field has keyboard focus. List pad 8 / 12 / 12; options 56 tall at least, pad 8 / 12, gap 12, radius 16 (= RP 28 minus the 12 list pad), a 36 px neutral lead tile. The active option has a raised neutral fill and a 2 px rule on its inline start, with no transition. A help line with the keys (Geist tabular, 20 tall) shows only for a fine pointer. Phones: the bottom sheet form on the sheet edges (16), 560 tall at most, lifted above the on-screen keyboard (`visualViewport`), with the 36 x 4 handle and no help line.
- Motion: glass settles. In: opacity and 8 px over 220 ms (phones: the sheet's 16 px) while the panel renders LITE, then the refraction fades on over 120 ms; on phones the panel never refracts (frame budget, as for the accept sheet). Out: opacity and scale 0.98 over 140 ms (phones: 16 px down). Reduced motion (`html[data-motion]` or the device setting): a 120 ms fade in and out for the panel and the scrim, nothing moves.


## 7. Components (`src/components/ui/`)

| Component | States and rules |
|---|---|
| `Button` | Variants `accept` (big, solid amber, check icon, square-ish corners), `decline` (big, solid graphite with a 2 px white outline, X icon), `primary` (plate tint, amber rim, text colour: never solid), `secondary`, `ghost`, `danger`. Sizes sm 36, md 44, lg 56 px. Sentence case. Press: small buttons sink 1 px and scale 0.98 over 80 ms. **accept and decline never move or scale**: a colour step and a 1 px inset shadow only. `loading` shows a spinner, sets `aria-busy`, keeps focus and blocks clicks. No accent shadow. |
| `StatusChip` | Icon + word, tones positive, negative, warning, info, neutral, `expected` (neutral with a clock: "waiting for it"). A tone change cross-fades over 140 ms. `drawIcon` draws the icon once (300 ms stroke draw, a small SVG). |
| `Chip` | Pill label, padding 0 8, sentence case. `glass` (quiet), `accent` (dark fill with an amber rim and icon, never solid orange, no glow), `outline`, `danger`, `checking` (dashed rim, same size: the reserved slot before the mode is known). `caps` only for PAPER and DEMO. The confirmed Paper mode chip is `glass`, not `accent`: amber means only our estimate and Accept bet. |
| `Badge` | Neutral glass with a tabular number and a 2 px ring in the surface colour, hidden at zero, spoken label with the full count. `max` caps the shown number (default 99, "99+"; bars pass 9 for "9+"). `dot` is the 6 px amber unread dot. The number pops once per change (scale 0.85 to 1, 140 ms); it never loops. |
| `StatTile` | Three fixed rows (label, figure, hint) so the figures of a row share a baseline. The status chip sits inline after the figure. A string value goes through `TickFigure`. Loading shows a skeleton. |
| `Disclosure` | Expander with `aria-expanded` and `aria-controls`. |
| `BrandMark`, `BrandLockup` (`ui/Brand.tsx`) | The brand mark (section 11) as one inline SVG: `size` 16, 24 or 32 (the height, `--brand-mark-h`), `mono` for one colour. The line is `currentColor`, the tick `--color-accent`. Always `aria-hidden`; the lockup's visible word or the parent link's label ("bet-ai, Home") names it. `markOnly` drops the word. |
| `InfoTip` | "?" button (24 px visible, 44 px hit area) that opens a glossary explanation. Enters 8 px from the button over 220 ms, leaves in 140 ms (`usePresence`). Escape or a click outside closes it, focus returns to the button. |
| `Tooltip` | Hover, focus or tap opens; Escape closes. Same entrance and exit as InfoTip. Never holds an action. |
| `Toast` / `useToast()` | Status chip + message + optional Undo. Polite live region (errors use `alert`). Enter 220 ms (opacity, 8 px), exit 140 ms; the others glide to their new place (FLIP, 280 ms). The timer tracks the time left, so hover or focus pauses it without restarting. Action toasts show a 2 px `TimeLeftLine`. `deadline` (epoch ms) hands dismissal to an outside clock such as `declineStore`'s `sendAt`: the toast then never pauses and never restarts. Its line is as long as `windowMs` when given (pass the full window, for example 10 000 for the undo window, when the toast is raised part way through it), otherwise the time from raising the toast to the deadline; never the 8 s action default. |
| `ConfirmDialog` | `alertdialog`, focus trap, focus starts on Cancel once the entrance ends, Escape cancels, focus returns to the opener as the exit starts. Entrance opacity and 8 px over 220 ms (LITE, then the refraction blooms on), exit opacity and scale 0.98 over 140 ms. Backdrop is `role="presentation"`. Title is a question, description says exactly what will happen, confirm label is an explicit verb, never "OK". |
| `BottomSheet` | Glass sheet from the bottom edge (handle hidden from 768 px). `data-state` entering, open, closing through `usePresence`: opacity and 16 px over 220 ms while LITE, refraction bloom 120 ms, exit 140 ms. `stickyFooter` keeps an action row visible while the body scrolls. `draggable` (off by default, handle only): rubber band above the start, dismiss past 30% of the height or faster than 0.5 px/ms. The accept sheet never passes `draggable`. Sheets default to `tintFloor="money"`, so the accept sheet is covered without opting in. `refract` (default `always`) sets when the settled sheet may refract; the accept sheet passes `never` on phones, where the bloom over the refracting bottom bar cost 33 ms frames at 4x throttle. |
| `EmptyState` | Neutral icon tile, title, what will appear here, optional next step. |
| `ErrorState` | Plain message (from the API client) and a Try again button. |
| `Skeleton` | Static `--skeleton-base` fill plus one band moved with transform (1600 ms, `contain: paint`). Shapes `line`, `block`, `card-rec` (title, two meter rows and a 56 px odds block). `radius` names a token (`text` 4, `figure` 6, `meter`, `card`, `tile`, `panel`, `pill`), never a raw number. Reduced motion: no band. Content replaces it at the same size. |
| `Spinner` | Rotating ring with a hidden label. Reduced motion: no rotation, a static three-dot glyph and the word "Working". |
| `SegmentedControl` | Native radios underneath, so arrow keys work. One `SlidingIndicator` glides to the chosen option. |
| `Switch` | `role="switch"` with the words On and Off inside the track. |
| `Slider` | Native range with `aria-valuetext` and a visible tabular value. |
| `MoneyInput` | Text input with `inputMode="decimal"`, tabular figures. Money stays a string; invalid keystrokes are ignored, a comma becomes a dot. |
| `Select` | Native select, styled. |
| `Field` | Label, hint, error (with icon) and "fruit" (the plain result of a setting), all wired with `aria-describedby`. |
| `Tabs` | WAI-ARIA tabs, arrows, Home and End. The list sits in `.tabs__bar`, a plate band on a busy backdrop. A 2 px accent underline on a whole pixel glides between tabs (`SlidingIndicator`, inset 12); the panel cross-fades over 120 ms. |
| `Breadcrumbs` | `nav` named Breadcrumb, current page marked. A plate band on a busy backdrop. |
| `SearchInput` | Search landmark, Escape clears, clear button. |

### 7.1 Motion primitives

| Primitive | Use it for | Rules |
|---|---|---|
| `SlidingIndicator` (`ui/SlidingIndicator.tsx`) | The one moving selection mark of a track: tabs, segmented controls, the nav pill (sidebar `axis="y"`, bar and rail `axis="x"`). | `aria-hidden`, absolutely positioned in a `position: relative` container, found by `selector`. Measures with `ResizeObserver`; glides with WAAPI translate plus scale on the axis over 220 ms `--ease-standard`. Labels never move. While present the container has `data-indicator`, which hides the per-item fill; under reduced motion it renders nothing and the per-item fill swaps instantly. |
| `TickScale` (`ui/TickScale.tsx`) | Every probability, confidence, sample size and time-left figure that deserves a picture (see 8.1). | Props `markers` (`{ id, value, tone: 'accent' or 'plain', label, caption? }`; a `caption` is pinned above its marker and slides from left aligned at 0 to right aligned at 100, so it never leaves the ruler), `value` (fill), `fillTone`, `scale` (`linear` 0 to 100, or `log` with `max` and labelled `ticks`), `majorEvery`, `gapLabel`, `target` (a full-height neutral hairline), `minStub` (a fixed 4 px start of the fill, so a count near zero reads as started, never as empty or an error), `drawId`. Numbers are display positions only, never money maths. `role="img"` with the whole reading in words. Draws in once per `drawId` per session. |
| `PriceScale` (`features/common/PriceScale.tsx`) | A pick's or a bet's chance: our estimate against the price. | Takes decimal string fractions, writes the gap with decimal.js ("Our chance is 2 points higher", `priceGapLabel`). Amber marker and fill for ours, neutral marker for the price. |
| `TimeLeftLine` (`ui/TimeLeftLine.tsx`) | A window that runs out: the DON'T BET undo window, action toasts, odds freshness. | 2 px `aria-hidden` hairline draining with scaleX on linear time. With `deadline` it starts at the right point through a negative `animation-delay` (`useDeadlineProgress`) and never restarts or pauses; without one it owns `windowMs` and can be `paused`. Static under reduced motion; the words next to it carry the time ("Undo is open for 10 seconds", then "Undo is no longer possible"). It only reads a deadline, never sets one. |
| `TickFigure` (`ui/TickFigure.tsx`) | A figure that can change on screen: odds after a price move, bankroll, results. | Renders the exact string; only changed characters roll (old 4 px up and out, new 4 px up and in, 220 ms). Never counts through intermediate values. Screen readers get one visually hidden span with the final string (`announce` makes it `aria-live="polite"`); the roll and the direction cue are `aria-hidden`. `showDirection` adds an arrow and "up" or "down" from `Decimal.cmp`. `frozen` stops all motion (the accept path once figures can be read). Width pinned in `em` from Geist's measured advances: `--figure-cell` (0.6em, a tabular digit) per character and `--figure-punct` (0.2em) for the point, the comma and the space after EUR. It is a minimum, so letters take their own width. Punctuation is never pulled in with negative margins: Geist's point and comma are already narrow, and tightening them hid the point ("6.65" read as "665"). `e2e/figures.spec.ts` checks that no point or comma overlaps a digit on the pick card and in the ACCEPT BET summary. `FigureText` splits a static string the same way (one visually hidden copy for screen readers, the split copy `aria-hidden`). |
| `usePresence` (`lib/motion/usePresence.ts`) | Anything that enters and leaves: sheets, dialogs, popovers, toasts. | Returns `{ mounted, state, ref }`; put `data-state` on the element and key CSS on it. Unmounts when the exit animation finishes (WAAPI `finished`), at most `exitMs + 100` (cap 400 ms) later. `onExitStart` fires as the exit begins: return focus there. With no running animation (reduced motion, tests) every step is immediate. Mark the closing element `inert` and `aria-hidden`. |
| `useMotionPreference` | Any WAAPI code. | `'full'` or `'reduced'` from `html[data-motion]` and `prefers-reduced-motion`, reactive. `getMotionPreference()` for non-React code. |
| `useFlip` / `playFlip` | Morphs: skip morph fallback, list reorder. | First and Last rects, transform only, WAAPI, 280 ms `--ease-standard`, instant when reduced. `translateOnly` for text. |
| `useInViewOnce` | First-view draw-ins (meters, tick scales, Help drawings). | `IntersectionObserver` at 0.6 and a per-session set keyed by id. |
| `startViewTransition` | Route changes and the skip morph. | Calls `document.startViewTransition` when it exists and motion is not reduced, else runs the update directly (an instant cut). |
| `useScrollingFlag`, `usePointerRim` | Installed by `LiquidGlass`; nothing else needs to call them. | One passive scroll listener and one pointer listener for the whole app, reference counted. |
| `diffDecimalString`, `decimalDirection` | Pure helpers behind `TickFigure`. | Per-character diff aligned on the right; direction by `Decimal.cmp`, `'same'` for invalid input. Never parse money to a JS number. |
| `morphPicks` (`features/recommendation/listMorph.ts`) | The skip morph, Undo, and picks leaving or arriving on a manual refresh. | Runs the DOM update (callers flush it) inside `startViewTransition` with `view-transition-name` `rec-{id}` and class `rec-morph` on the picks within one screen of the viewport, only for the transition. `html[data-vt="picks"]` keeps the page itself still (no root fade, no `vt-page` rise). Groups move over 280 ms `--ease-standard`, cropped, never stretched. Without the API: FLIP (translate only) plus a fade of the morphing card. Reduced: an instant cut. Store work always comes first. |
| `PriceInstrument` (`features/recommendation/PriceInstrument.tsx`) | The price block of a pick card and the detail page. | Two printed chances with 2 px keys that match the ruler's markers, the shared `PriceScale` under them, and the expected return. Figures static from the first frame. |
| Picks grouped by match (`pages/picks/PicksPage.tsx`, `picks.css`) | The Picks list. | The match line (`MatchHeader` from `features/recommendation/cardParts.tsx`, a level 3 heading so a screen reader can jump between matches) is drawn once, inside the list item of the match's first pick (`.picks-list__item--match`), 12 above that pick; the cards pass `showMatch={false}`. Picks of one match keep the 24 spine; a new match starts 40 below the last pick (24 plus 16). Opening a pick sends that group line to the detail page as its title. |
| `heldList` (`pages/picks/heldList.ts`) | The picks list under background refetches. | Pure: `reconcileHeld` holds new picks back and keeps picks that ran out of time in place; `commitHeld` (manual refresh) lets them leave and brings the held ones in; arrivals rise 8 px, 40 ms apart, first 5 only. |
| CSS: `.enter`, `.enter-stagger` | Content blocks and lists on first data arrival (never on refetch). | `.enter`: opacity and 8 px over 220 ms. `.enter-stagger > *` with `--i`: 40 ms apart, capped at 200 ms (six items move). Reduced: a 120 ms fade. |
| CSS: `.page-head`, `.plate-band`, `.figure`, `.scroll-depth`, `.vt-page` | Layout and surface utilities in `styles/global.css`. | Page head: title left, chips right, last baseline, 24 below. Section heads are the `Section` component (`.f-section__head`). Scroll depth: hairline and shadow over the first 80 px of scroll (scroll timeline, static elsewhere). |

## 8. Motion

Motion conveys state, cause and effect, and calm precision. It never urges action: no pulses, no attention loops on badges or buttons, no confetti, no counters that run up, no win effects. Nothing loops except loading. ADR 0017.

### 8.1 Signature: the tick scale

One visual idea runs through the whole app. A 0 to 100 hairline ruler with a minor tick every 4 px of the grid and a major tick every 10% sits under every probability, confidence, sample-size and time-left figure. On a pick, our estimate (a 2 px amber marker plus fill) and the bookmaker's implied chance (a neutral marker) share one scale, and the gap is written in plain words ("Our chance is 2 points higher", `PriceScale`). On Results the same ruler runs on a log scale (1, 10, 100, 1,000, 7,700) and says "You are here: 3 finished bets". The DON'T BET undo window and odds freshness use the same hairline as a draining or filling line (`TimeLeftLine`). Hairlines sit on whole device pixels; the ruler is drawn with repeating gradients, markers are snapped with `round()` where supported. Contrast: the minor ticks and the baseline are decorative texture (white at 0.2, about 1.7:1 on graphite) and carry no meaning on their own. The 10% majors (`--color-text-faint`), both markers and the printed figures meet 3:1 or more, and the ruler's `role="img"` label says the values in words, so WCAG 1.4.11 is met by the parts that carry meaning.

Never use the bar or the ruler as the only signal: the number or the words are always printed next to it.

#### 8.1.1 Where it runs in the money area (Results, My bets, Accounts)

- **Results, "You are here".** `SampleRuler` (`pages/performance/SampleRuler.tsx`) puts the finished-bet count on a log `TickScale`: labelled majors 1, 10, 100, 1,000 and the rounded target (a power of ten within a quarter of a decade of the target is left out so labels never collide), one amber marker with the caption "You are here: 3 finished bets", a neutral fill with a 4 px stub and a target tick. With no target yet the top is the next power of ten (at least 100). The big ruler (24 px) sits in the "Is there an edge?" card, the one hero card on the page (`refract="in-view"`); each evidence card has a 16 px one. It replaces the accent progress bar, so "early" never reads as an error or a loss. The printed "3 of about 7,700 needed" is static from frame 1. The caption is one sentence: "About 7,700 finished bets are needed before profit can show skill rather than luck (assuming a 4.0% edge at average odds of 3.99)."
- **Results table.** Strategies that have made no picks are named in one line under the table ("No picks yet: ..."). A missing figure is an empty cell with "Not available" for screen readers only. The calibration chart waits for 20 finished bets and shows "Too early to tell" until then. Below the sample threshold one cell spans ROI, Accuracy score (Brier) and Beat the final price: "Too early to tell: 3 of about 7,700 finished bets", said once. The hourglass chip sits only in the name cell, on its own line under the name. Numeric headers are right-aligned. Phones get one panel of quiet rows (three figures per line), not a card per strategy.
- **Calibration chart.** Gridlines are non-scaling `--hairline` strokes with `crispEdges`; tick labels are tabular `--color-text-faint`; our series is amber, the perfect line neutral and dashed, with its key in the empty bottom right corner. Dots grow with `transform: scale()` (never `r`). It draws in once in view (line fades over `--dur-slow`, dots grow 40 ms apart, capped at 200 ms); static under reduced motion.
- **My bets.** Tabs All, Open, Needs attention and Finished split the bets with no overlap; a tab with no bets is hidden unless it is open, and older `?tab=` names (waiting, problems, accepted, settled) still land. The paper or real money switch shows only once both kinds of bet exist. Desktops (1180 px and up) get the table; phones and tablets get stacked cards, so nothing clips from 768 to 1179 px. The bookmaker moved into the bet's subline and the reference into the History expander, so the 7 columns fit at 1180 px. Headers: "Your odds", "Stake", "Return" (sub-label "paid back" in the header; a row note only where it differs), right-aligned, cells on `vertical-align: baseline` so every figure of a row sits on one line, figures in Geist tabular. The result is the one strong `StatusChip` of a row (icon and word, no win effect); the state is quiet text with a 16 px icon. Rows rise in (`.enter-stagger`) on the first data of the session only, never on a refetch or a tab switch; the class comes off 600 ms after mount, so a row added by a refetch or a History row shown later never rises. A state or result that changes on a refetch cross-fades in over `--dur-fast`. If the table still overflows, it gets an edge fade mask, a "Scroll for more" hint and becomes a focusable region.
- **Accounts.** Accounts that hold practice money show `StatTile`s (Balance, In open bets, and Free to bet only when it differs from the balance) on one baseline; their figures are `TickFigure`s that roll only the changed characters and land on the server string. Bookmaker accounts without money are quiet rows in one panel (hairline separators, `--surface-*` tokens only), each named "Provider · EUR", with "What it can do" ("4 of 6 ready") in a disclosure. A made-up account shows only the DEMO chip and the demo note is said once, in the section head; there are no Connect or Remove access buttons, and nothing hints at real-money betting.

### 8.2 Tokens

| Token | Value | Use |
|---|---|---|
| `--ease-out` | `cubic-bezier(0.16, 1, 0.3, 1)` | Entrances. |
| `--ease-exit` | `cubic-bezier(0.4, 0, 1, 1)` | Leaving. |
| `--ease-standard` | `cubic-bezier(0.2, 0, 0, 1)` | Moves, FLIP, shared elements, indicators. |
| `--ease-linear` | `linear` | Progress and time-left lines only. |
| `--ease-in-out` | `cubic-bezier(0.65, 0, 0.35, 1)` | The skeleton band only. |
| `--dur-instant` | 80 ms | Press. Focus never transitions. |
| `--dur-fast` | 140 ms | Hover, rim light, chip cross-fade, badge number. |
| `--dur-base` | 220 ms | Popovers, indicators, digit tick, list stagger item, sheet and dialog entrance. |
| `--dur-move` | 280 ms | FLIP morphs, skip morph, route shared elements. |
| `--dur-slow` | 380 ms | Meter draw-in. |
| `--dur-bloom` | 120 ms | Refraction fade-on after a surface settles. |
| `--dur-exit` (`--dur-exit-ratio` 0.6) | 140 ms | Sheet, dialog, toast and popover exits (60% of the entrance). |
| `--dur-loop`, `--dur-spin` | 1600 ms, 900 ms | Skeleton band, spinner. |
| `--dur-fade-reduced` | 120 ms | The one fade left under reduced motion. |
| `--stagger-step`, `--stagger-cap` | 40 ms, 200 ms | `min(var(--i) * 40ms, 200ms)`: at most six items move. |
| `--rise-sm`, `--rise-md`, `--rise-lg` | 4, 8, 16 px | Digits and page title; content, stagger, toast, popover, dialog; sheet (the maximum anywhere). |
| `--press-scale` | 0.98 | Small chrome presses and the dialog exit only. |

No spring and no overshoot anywhere: bounce reads as playful or casino-like. `lib/motion/tokens.ts` mirrors these for WAAPI code.

### 8.3 Choreography rules

1. One moving thing per region at a time.
2. Parents move as one block. Only lists stagger: at most six children, capped at 200 ms, on first data arrival only, never on refetch.
3. The effect starts at the cause: sheets from the bottom edge, popovers from their trigger (8 px toward it), the nav pill from the old item to the new one.
4. Refraction never animates. A moving surface renders LITE, and refraction blooms on (120 ms) once it is at rest.
5. Only transform, opacity and filter are animated. No layout properties, no `background-position`, no SVG `r`. At most four refracting surfaces at once.
6. Accept path: see 8.6.
7. Figures never count through intermediate values. A changed string either cross-fades or rolls only the changed characters, and always lands on the server string. Direction comes from `Decimal(new).cmp(old)` and is shown as an icon plus a word.
8. No motion that invites action.
9. Exits run at 60% of the entrance on `--ease-exit`. Focus is returned at the start of the exit.
10. Performance budget: 16.7 ms p95 frames on a 390 x 844 phone at 4x CPU throttle for the `/picks` scroll and the sheet open, and a click that opens the accept sheet under 50 ms to the next paint. Check the sheet with `node apps/web/scripts/measure-accept-sheet.mjs --url <web>` (by hand, not in CI: frame timing on shared runners is too noisy to gate on).

### 8.4 Component motion

| Component | Motion |
|---|---|
| Button (sm, md, ghost, secondary, primary) | Press: translateY(1px) and scale(0.98) over 80 ms, release over 140 ms. Focus ring instant. |
| `btn--accept`, `btn--decline` | Background and inset shadow only. No transform, no scale. |
| Interactive glass | Press sinks 1 px, shadow 2 to 1, rim to 0.7 over 80 ms, release 140 ms. No scale. |
| BottomSheet | Enter: opacity and 16 px over 220 ms, LITE, then the 120 ms bloom. Exit: opacity and 16 px over 140 ms. Backdrop on the same timeline. Drag from the handle only, opt in. |
| ConfirmDialog, popovers, update prompt, palette | Enter: opacity and 8 px over 220 ms. Dialog exit: opacity and scale 0.98 over 140 ms. Popover exit: fade 140 ms. The update prompt enters the same way and leaves with opacity and 8 px over 140 ms through `usePresence`; its icon tile is neutral (no amber, no glow). It steps aside while a modal is open or a Don't bet can still be undone, and comes back once the undo window closes, so it never covers the Undo button. The notifications panel enters and leaves 8 px toward the bell. |
| Toast | Enter opacity and 8 px (220 ms), exit opacity and 8 px down (140 ms), siblings FLIP over 280 ms. Action toasts show a `TimeLeftLine`. |
| Tabs, SegmentedControl, nav pill | `SlidingIndicator`: translate plus scale over 220 ms `--ease-standard`. Labels never move. Tab panel cross-fades 120 ms. The active nav icon changes colour only. |
| Meter, TickScale | Fill is full width and `scaleX(var(--p))` from the inline start, round ends from `clip-path` on the track. Draws in once on first view (380 ms, 40 ms apart across one card's meters); later it moves only if the value string changed. The printed value is static from frame 1. TickScale: ticks grow over 220 ms, then markers fade in place over 140 ms with no travel. |
| TickFigure | Changed characters only, 4 px out and in over 220 ms. |
| Badge | Number scale 0.85 to 1 and fade over 140 ms, once per change. |
| Skeleton | Static fill plus a transform band (1600 ms). Content replaces it with a 140 ms cross-fade at the same size. |
| StatusChip | Tone change cross-fades over 140 ms; optional icon draw once (300 ms). |
| Route change | React Router `viewTransition` on every NavLink and Link of the shell and Home, gated by `useRouteTransition()` (the API exists and motion is full, the same rule as `startViewTransition`). The root's old and new images cross-fade over the same 180 ms on the same linear curve; with the default plus-lighter blend their opacities add up to 1, so unchanged pixels (navigation, chips, bell, backdrop, the safer gambling footer) stay exactly still without names. `main.vt-page` rises 8 px on enter only and the page title (`vt-title`) cross-fades and rises 4 px. Names are set only while a transition runs (`html:active-view-transition`), because a named element is a backdrop root in Chromium and glass inside it would stop blurring (measured: the notifications panel lost its blur under a named top bar). Fallback: an instant cut. |
| Pick card | Never moves on its own. Odds: `TickFigure` (Geist 600 tabular, width pinned in em) plus "Price went up from 6.40" (icon and words) in place of the price label for 3 s. Price scale draws in once. Expiry: content to 60% over 220 ms, buttons replaced by a "Ran out of time" note in place. Phone decide bar: sticks only after the price block passed its top edge (second `IntersectionObserver` in `stickyBar.ts`); same box at rest and stuck, only the plate, top hairline and a 12 px blur come and go. |
| Skipped row | The card is leaving as soon as the skip is in the store: both decision buttons are disabled for the frame or two before the morph swaps the row in, and `useDecline` ignores a second DON'T BET while a skip for the pick exists, so the undo deadline can never move. Morphs from the card (`morphPicks`, 280 ms). A 2 px `TimeLeftLine` reads the store deadline. The per-second count is an aria-hidden 2 ch tabular span; the status sentence is said once. Undo and, after the window, "Skipped" with a check share one slot, so nothing moves. |
| New picks pill | Zero-height sticky slot under the top bar, so the pill floats over the list and never pushes a card. Rises 8 px once; never pulses. |
| Scroll depth | `.scroll-depth` gains its hairline and `--shadow-1` over the first 80 px of scroll (`animation-timeline: scroll(root)`, under `@supports`). Static elsewhere, off when reduced. The title never scales. |

### 8.5 Reduced motion

`html[data-motion]` is `system`, `reduced` or `full` (Settings, Look and feel). `reduced`, or `system` with the OS asking for reduced motion:

- Every `--dur-*` becomes 0.01 ms except `--dur-fade-reduced` (120 ms). Every `--rise-*` becomes 0 and `--press-scale` 1, so entrances and exits are pure opacity at most 120 ms long.
- Loops are removed, not run once: the skeleton band is `display: none` (the static fill stays) and spinners stop (`Spinner` shows three static dots and "Working"). Explicit `[data-motion]` rules in `global.css` replace the old `animation-iteration-count: 1` hack.
- `SlidingIndicator` renders nothing (per-item fills swap instantly), View Transitions run at 0 s apart from a 120 ms root fade, meter and tick-scale draw-ins, digit ticks and the pointer rim are off, and `TimeLeftLine` is static while its words stay.
- `useMotionPreference()` reads the same rule, so WAAPI code obeys it too.

**Checked in a browser.** The once-only motion rules are covered by Playwright as well as unit tests: `e2e/live-motion.spec.ts` (Live entrance and lineup Expired), `e2e/health-motion.spec.ts` (status icon draws only on a change), `e2e/picks-timing.spec.ts` (expiry in place, the held notice never moves a card) and `e2e/skip-double-tap.spec.ts` (one skip and one toast for a double tap). They record `animationstart` events, so a replay on a refetch fails the test.

### 8.6 Accept path rules

- The accept sheet enters as one block (opacity and 16 px over 220 ms), so the figures are within 16 px of their final place from frame 1 and are never revealed late. Focus lands when the entrance ends.
- Every step of the sheet (summary, confirm, sending, result, price changed, error) puts all its buttons in the sheet's sticky footer (`acceptSteps.tsx`), so no action scrolls away and the buttons sit in the same place from step to step.
- Nothing inside the sheet staggers or ticks. A price-moved table may use `TickFigure` once, when it mounts, before the confirm control can receive a click; the control is present and placed, never moved.
- ACCEPT BET and DON'T BET get no scale and no translate on press, only a colour step and a 1 px inset shadow.
- The 10 second DON'T BET undo window is unchanged. Its hairline only reads the store's deadline (`TimeLeftLine deadline`, or `Toast deadline`).
- The sheet keeps `tintFloor="money"` (0.62 or more) and the 0.72 scrim. `draggable` is never on. On phones it stays LITE after it settles (frame budget); from 768 px it blooms.
- Opening it redraws only the sheet: the open state lives in `AcceptSheetHost` (in `RecommendationCard.tsx`), not in the card. The host sits at the end of the card whatever the card shows, so a pick that runs out of time or changes status while the sheet is open never takes the sheet or its result away. The sheet is built on the first click (a closed sheet costs no card anything) and the confirm step with its fresh idempotency key is set while rendering, so the sheet commits once per opening. The in-view card behind it stops refracting while it is open (4.3.1).
- The DEMO and PAPER chips are on screen from the first paint (`ModeStatusChips` reserves their slot with `checking` chips). The safer gambling note stays.

### 8.7 Area screens: Live, Health, Help, Settings

| Screen | Signature | What moves, and how |
|---|---|---|
| Matches | The role change signal | The page is called Matches (`/live`). A role-change row is a neutral raised surface (`--surface-hover`, 1 px line) with a 2 px rule on its inline start; a big role change (the signal the product looks for) sets its player name in semibold, with no amber. A card with no changes says "No role changes yet." A row that is new in this tab (`useNewKeys` in `lib/motion/sessionSeen.ts`: the first data arrival, or a row a refetch adds) rises 8 px and fades in (stagger capped at 200 ms), then its rule draws in once with scaleY. A revisit or a same-data refetch moves nothing. No live dot, no pulse. The lineup chip says Lineup confirmed (positive, check), Lineup expected (`expected` tone, clock) or No lineup yet (warning, triangle); role certainty says Confirmed, Our guess (`expected` tone) or Not sure (warning). The fixture status chip shows only where the section title does not already say it (Finished or moved). Lineup freshness: a 2 px filling hairline (`--p`, scaleX, steps once a minute) toward the moment lineup news goes stale, using the backend's defaults (15 minutes within an hour of kick-off, 6 hours before). Its words say what they measure ("Lineup updated 4 min ago"). At that moment it says "Lineup out of date." with a clock icon; there is no colour change before that. The line runs only for a match that has not kicked off: once a match is live, finished, postponed or cancelled (or past its kick-off time) a lineup cannot go stale, so the card says only "Lineup updated X ago", with no hairline and never "out of date". The fixture API has no odds, so the line measures the lineup news. The three groups (Playing now, Coming up, Finished or moved) use `Section`, like every page, and the intro is full text colour on the calm default (plate band on a busy backdrop). |
| Health | All good, drawn once | Overall status first (`aria-live="polite"` on the status word), then The basics and Data feeds on a 5 / 7 grid from 1024 px whose heads share a subgrid row, so both cards start on one line. Every section uses `Section` (plate band on a busy backdrop only), not pills. Feeds that are not set up share one row and one chip; the bookmaker connections are one table (a row per capability, a column per connection); the activity log shows 20 entries at a time with "Show 20 more". The hero glyph and each status chip's icon draw once (300 ms stroke draw) the first time they are shown in the tab, and again only when the status changes (`useDrawOnChange`); the tone cross-fades over 140 ms and the word changes in the same frame. The hero tile is neutral; only the glyph carries the status colour. |
| Help | One signal per drawing | The top bar shows no eyebrow on Help ("Plain words" only repeated the title; an empty `handle.eyebrow` renders none). What's new is the last section (its `data-whatsnew` anchor kept), with dates as "16 December 2026"; the What's new box has Close and a button that names where it goes ("Go to Settings"). Step numbers are Geist tabular figures in `--color-text-faint`. Each illustration spends amber on exactly one element (the run line, our bar, the yes mark, the check); everything else is a 1.5 px neutral hairline. Once per session, when a drawing is half in view, its strokes draw in (stroke-dashoffset, 380 ms) and the signal follows 220 ms later; fills fade in place. Static under reduced motion and in print. |
| Settings | Quiet tiles, amber only where chosen | Icon tiles are neutral (`--color-text-muted` on `--surface-hover`). The orchard colours live only on the fruit glyph strokes (`.st-fruit-glyph`, mixed 70% with the muted text colour). Section numbers are quiet tabular figures in `--color-text-faint`. On the phone lists the summary line (the current value) is `--color-text` at the medium weight with tabular figures, so it reads apart from the muted description above it; never a status colour. Amber is kept for the selected leaf icon in the navigator, the chosen option border (betting mode cards, chips) and the chosen background thumbnail ring. Chosen and Locked labels are sentence case. Copy: one description per level; a leaf's help line only when it says something the title and control do not; the fruit line only when it states the current effect with a value (`quietFruit` leaves it out for named choices and switches, keeping the sentence for the confirm dialog); a branch with one leaf has the leaf's name. Email, push and Telegram alerts are locked "Coming later" rows with no address fields. A failed save is said once, under the control: "Not saved: reason" (no chip by the title). Segmented controls use `SlidingIndicator`. A leaf found by search keeps its box: a ring on `::before` (behind the leaf's content: `isolation: isolate` on the leaf, `z-index: -1` on the ring) 12 px outside it fades on and off once over 2.6 s (opacity only; reduced: on and off with short fades). Literal colours in `settings.css` are tokens now; the only literals left define local tokens (`--orchard-*`, `--st-line-hover`, `--st-on-negative`, `--st-sample-stripe`). The Glass effect sample sits on neutral white and graphite stripes at two angles, so the bend shows without spending amber. |

## 9. Accessibility rules

- WCAG 2.2 AA contrast: body text at least 4.5:1, large text at least 3:1, on the tint, over the brightest preset.
- Status never by colour alone (icon + word).
- Touch targets at least 44 px, primary navigation 48 px or more.
- Every icon is `aria-hidden`; the word next to it is the name. No icon-only navigation.
- One visible focus ring everywhere: 2 px `--color-focus` with a 3 px offset. Never removed.
- Text fields and selects (`.money-input`, `.select`, `.search`) draw the ring on their box: keyboard focus (`:has(:focus-visible)`) turns the 1 px border `--color-focus` and adds 1 px outside it, a solid 2 px ring that appears instantly. A pointer click only tints the border with the soft 3 px halo.
- Chart points that open a tooltip keep a hit area of at least 24 px at the narrowest phone (the calibration chart's hit radius is 25 chart units, drawn at about 0.5 scale at 320 px).
- Dialogs and sheets trap focus and return it. Escape always closes the topmost overlay.
- Text selection, caret, scrollbars and placeholder text are themed from the palette.
- Must work at 130% text size and 200% browser zoom without horizontal scroll (Playwright checks pending).
- `forced-colors` mode keeps borders on chips and buttons.

## 10. Copy rules

- Short sentences. Say what happens, then why. "No bet can be placed until you turn this off."
- Buttons name the action: "Accept bet", "Don't bet", "Yes, stop betting", "Try again". Never "OK" or "Submit".
- Errors say what went wrong and what to do: "Can't reach the server. Check that it is running."
- Numbers come with meaning: "28% (about 1 in 4)", "+40% expected return" (the ? tip says it is an estimate).
- Confidence is never called a chance of winning.
- Demo records always say DEMO. Paper bets are called paper bets.
- No em dashes, en dashes or double hyphens. Use commas, colons, brackets or a new sentence. Write ranges with "to".

## 11. Brand mark

**The reading.** One amber tick standing on one line: the app's tick scale reduced to a single reading. The line is the scale, the tick is our estimate, so amber keeps its one meaning. It is drawn from memory in two strokes and needs no explaining. No football, no chart arrow, no sparkle, no gradient, no glow, no tile behind it in the app.

**Construction.** A 9 × 8 module grid, filled rectangles only. The line is 9 × 1 modules along the bottom. The tick is 2 × 7 modules (1 to 3.5, a measurement rather than a block) standing on the line with its left edge 5 modules in, so the reading sits past the middle. That off-centre tick is what keeps the mark from reading as a symmetric up tack (⊥); keep it in every use. Masters: `apps/web/brand/` (`mark.svg`, `mark-mono.svg`, `favicon.svg`, `app-icon.svg`, `app-icon-maskable.svg`, `app-icon-monochrome.svg`); the component `ui/Brand.tsx` draws the same rectangles. The masters must be valid XML: browsers load an SVG favicon with the strict XML parser, so a double hyphen inside a comment leaves the tab icon blank (`brandFiles.test.ts` parses every brand and public SVG).

**Colour.** Line `currentColor` (`--color-text` on graphite, ink on light), tick `--color-accent` `#ff5a1f`. One colour (`mono`, `mark-mono.svg`): both in `currentColor`. Icon tiles are `--color-base-raised` `#0e1014`, the line on them `--color-text` `#f4f5f7`.

**Sizes.** The size is the height. Use heights where a module is a whole pixel: 16 (2 px modules, 18 × 16), 24 (3 px), 32 (4 px). Minimum size 16 on screen; the favicon is hand-hinted at 16 (1 px modules, the mark at 3, 4 on the 16 grid) and stays crisp at 32 and 48.

| Use | Size | Where |
|---|---|---|
| Sidebar | 16 lockup | `AppNav.tsx`, 44 px home link, mark on the item icon line |
| Rail | 24 mark only | `AppNav.tsx`, 44 × 44 home link |
| Sign in | 24 lockup (36 px serif wordmark) | `AuthScreens.tsx`, top of the brand side; the brand side also shows the mark rebuilt large (baseline and amber reading) |
| Favicon | 16 grid on a 3.5 radius tile | `public/favicon.svg`, `favicon-32.png`, `favicon.ico` (16, 32, 48) |
| Desktop app | 1024 grid: body 824 at inset 100, radius 185, mark on a 48 module (432 × 384, about 52 percent of the body) | `public/icons/icon-192.png`, `icon-512.png` |
| Maskable, Apple | full bleed, mark on a 60 module (540 × 480), farthest corner 382 from the centre, inside the 410 safe circle | `icons/icon-maskable-*.png`, `apple-touch-icon.png` (180) |
| Monochrome | as maskable, white on transparent | `icons/icon-monochrome-512.png` |

The PNGs and the ICO are built from the masters with `npm run icons -w @bet-ai/web` (`apps/web/scripts/build-icons.mjs`, the Playwright Chromium). The manifest and the install steps are in `apps/web/README.md`, Install as a desktop app.

**Wordmark.** "bet-ai" in lowercase, Instrument Serif 400, "bet-" upright and "ai" in the true italic, tracking 0, at 1.5 × the mark height (24 next to a 16 mark, 36 next to a 24 mark). The line sits on the text baseline and the word starts 4 modules (half the mark height, 8 at 16) after the mark. Never set it in caps, never split "bet" and "ai" by colour or weight (the italic is the only difference).

**Clear space.** At least 4 modules (half the mark height) on every side of the lockup: 8 at 16, 12 at 24. The sidebar link leaves 14 above and below the 16 mark, the sign-in brand side 48 around the 24 lockup (the gutter on phones).

**Do.** Keep the tick amber and the line neutral in colour. Keep the tick off centre and on the line. Size by height on whole-pixel modules. Let the link or the word name it.

**Do not.** Centre the tick, move it off the line, stretch, rotate or round the corners. Add a gradient, glow, shadow, outline or a tile behind it in the app. Put amber on the line, or use the mark as a progress bar, chart or bullet. Animate it. Set it below 16 px.
