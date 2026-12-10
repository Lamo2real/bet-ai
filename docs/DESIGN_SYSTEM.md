# Design system

Status: **implemented** (Stage 1 web foundation). Code lives in `apps/web/src`. This page explains how the bet-ai interface looks and behaves, and the rules every screen follows.

## 1. Principles

1. **Plain words first.** A 12-year-old must understand every screen. Jargon is allowed only second, next to a "?" that explains it (see `src/lib/glossary.ts`).
2. **The AI suggests, you decide.** The two decision buttons (Accept bet, Don't bet) are the loudest things on any screen that has them. Nothing else uses the solid orange button shape. Chips and the Review picks button use the glass tint with an orange rim.
3. **Never colour alone.** Every status has an icon and a word. Colour is only a second signal.
4. **Safe by default.** Dangerous actions ask first and say exactly what will happen. Paper mode and demo data are always visible in the top bar.
5. **Real glass, not fog.** Panels bend what is behind them (refraction). Blur alone is only the fallback.
6. **Dark first.** The product is used at night during matches. One near-black navy base, one orange accent.

## 2. Tokens

All tokens are CSS custom properties in `src/styles/tokens.css`.

| Group | Tokens | Notes |
|---|---|---|
| Base | `--color-base` `#05070f`, `--color-base-raised`, `--color-base-sunken` | Near-black navy. `body` always has an explicit background. |
| Text | `--color-text` `#f5f7fb`, `--color-text-muted` `#b9c1d4`, `--color-text-faint` | Muted text is chosen to reach WCAG AA on `--glass-tint-strong` (not yet measured on every backdrop). Faint is for decoration and meta only. |
| Accent | `--color-accent` `#ff5a1f`, `-hover`, `-pressed`, `-soft`, `-line` | The only accent. Text on orange uses `--color-text-on-accent` (near black, about 6.5:1). White on orange fails AA, so we never use it for small text. |
| Status | `--color-positive`, `--color-negative`, `--color-warning`, `--color-info`, `--color-neutral` (+ `-soft`) | Always paired with an icon and a word (`StatusChip`). |
| Glass | `--glass-tint-clear`, `--glass-tint`, `--glass-tint-strong`, `--glass-solid`, `--glass-rim`, `--glass-glow` | Tints sit between the bent backdrop and the content. |
| Type | `--text-2xs` to `--text-4xl` | Large sizes use `clamp()` so they scale with the screen. |
| Space | `--space-1` (4 px) to `--space-16`, `--gutter` (fluid) | 4 px grid. |
| Card padding | `--card-pad-block`, `--card-pad-inline` | Every glass card and feature panel: 20 / 16 under 480 px, 20 / 20 from 480, 24 / 24 from 768. Tiles (stat tiles, help steps) keep 20, toolbars 16, table panels 8 / 12. |
| Radius | `--radius-xs` 8 to `--radius-xl` 28, `--radius-pill`, `--radius-navbar` 26, `--tile-ratio` 0.3 | Glass panels 28, cards 22, inputs 12, pills `--radius-pill` (never a raw 999). Nested corners share one centre: inner radius = outer radius minus the padding between them (bar tab 26 − 6 = 20, rail tab 26 − 8 = 18, sidebar item 28 − 12 = 16). Icon tiles: radius = size × `--tile-ratio`. |
| Shadow | `--shadow-1` to `--shadow-3`, `--shadow-accent` | Always an offset plus a soft blur. |
| Layers | `--z-background` 0 up to `--z-skip` 100 | Background, content, top bar, nav, popover, sheet, dialog, toast, tooltip, skip link. |
| Motion | `--dur-instant` 80 ms, `--dur-fast` 140, `--dur-base` 220, `--dur-slow` 380, `--ease-out` | See section 8. |
| Sizes | `--touch-min` 44 px, `--touch-comfy` 48 px, `--bottom-nav-h`, `--rail-w`, `--sidebar-w`, `--nav-inset` 16, `--nav-tab-h` 56, `--nav-tab-icon` 24 | One inset between the window edge and the bottom bar, rail, sidebar and phone sheets, equal to the phone gutter. |

**Text size setting.** `html[data-text-scale]` is `100`, `115` or `130`. It sets the root font size, and every size in the app is in `rem`, so the whole interface grows. `prefers-contrast: more` thickens tints and lines.

**Dimensional drawings.** `docs/design/dimensional/` holds a measured drawing of every main screen and a motion film of each. Design new UI on those sheets first and check changes against them; after a layout change, re-measure and rebuild the sheets (see the README there).

## 3. Typography

- **Geist Variable** (self-hosted via `@fontsource-variable/geist`) for everything.
- **Geist Mono Variable** only for eyebrow labels, short codes (DEMO DATA, PAPER MODE) and data such as odds tables.
- **Page title:** `--text-4xl`, weight 820, tracking `-0.035em`, line height 1.04.
- **Eyebrow:** the small label above a page title. Mono, `--text-2xs`, uppercase, tracking `0.16em`, with an orange dot (`.eyebrow`). One per page, in the top bar. The brief pins this pattern; do not add eyebrows above other headings.
- **Body:** `--text-md`, line height 1.55, measure about 65ch.
- Numbers that line up (money, odds, counts) use `.tabular` (tabular figures).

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
5. **Apply** as `backdrop-filter: url(#id) blur(1.5px) saturate(1.6)` inline on the element.
6. **Body:** 1 px lit rim (inset highlight top and left, softer bottom and right), a gradient hairline drawn with a masked `::after`, a soft inner glow and an outer offset shadow.

### 4.2 Tuning (`GLASS_RECIPES`)

| Variant | Radius | Bezel | Scale | Dispersion | Blur |
|---|---|---|---|---|---|
| panel | 28 | 52 | 130 | 0.08 | 1.5 |
| card | 22 | 38 | 100 | 0.08 | 1.5 |
| navbar | 26 | 24 | 70 | 0.10 | 2 |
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

`prefers-reduced-transparency: reduce` forces FULL down to LITE. The effective mode is on `html[data-glass]` and on each panel as `data-glass-render` (`refract`, `lite`, `off`).

### 4.4 Contrast

Text never sits on the bare backdrop. The tint is the element background, which paints over the bent backdrop. Refracting panels use a lighter tint than LITE panels because the bend already breaks up busy detail, but body text always sits on at least `--glass-tint`. The background dim setting adds a second safety layer.

**Text plates.** Page headers (eyebrow and title), the Overview greeting, Picks intros, section titles and descriptions, breadcrumbs and tab lists sit on a dark glass plate (`--plate-tint`, 80% near-black, blurred), and the mode chips use the same tint. The plate alone is solid enough for muted text to reach 4.5:1 and the big title 3:1 on a pure white picture. Selectors are listed in `styles/global.css` ("Text plates"). A new bare text block must be added there.

**Measured.** `e2e/custom-background.spec.ts` uploads a near-white picture and a black and white checkerboard at the default dim of 30, hides the letters, screenshots each text box and checks the real text colour against the pixels behind it (4.5:1, 3:1 for the page title).

## 5. Backgrounds

Component: `src/components/background/`. A fixed full-screen layer behind the app (`aria-hidden`). Each preset is drawn once per viewport size on a canvas (seeded, so it does not change between reloads), never animated.

| Preset | What it is |
|---|---|
| STRIPES | Diagonal beams of blue light with bright cores, fading to navy at the bottom. |
| CITY | Three layers of skyline with lit windows, a road with red tail lights and white head lights, wet road reflections. |
| SILK | Overlapping flowing folds in blue, violet and a touch of orange, with a vignette. |
| EMBER | Warm sparks and soft bokeh rising from a glowing bottom corner. |
| CODE | Dim syntax-coloured lines of an original snippet (fictional data), with line numbers. |
| CUSTOM | The user's own picture, `object-fit: cover`. |
| COLOR | One to three user-chosen colours (flat or linear gradient), saved on the device. Bright colours are auto-darkened like bright pictures. |

- **Dim:** `appearance.backgroundDim` (0 to 80, default 30) is a dark layer over any backdrop. For a custom picture the average and 95th percentile brightness are measured when it is saved (`luminance.ts`, 96 px canvas sample) and the darkening is raised automatically for bright pictures (a near-white picture gets about 70%). The Look & Feel slider says "Auto-adjusted for a bright picture" and has "Use my setting instead" (the choice is kept on this device).
- **Custom picture:** `saveCustomBackground(file)` checks it is an image and at most 15 MB, downscales it to 3840 px on the long edge with a canvas, and stores the Blob in IndexedDB under `bg-custom` (via idb-keyval). It never leaves the device. `clearCustomBackground()` removes it. Errors are plain sentences (`BackgroundImageError`). If CUSTOM is chosen but no picture is stored (another browser, cleared data), STRIPES shows and a one-time notice with a "Choose a picture" button explains why. The picker says "Your picture is saved on this device only".

## 6. Navigation per breakpoint

| Width | Navigation | Notes |
|---|---|---|
| Under 768 px (phones) | Glass bottom navbar: Home, Picks (badge with picks waiting), Bets, Live, More | No sidebar at all. Labels under icons, 56 px tall targets. More opens a glass bottom sheet: Accounts, Results, Settings, System health, Help. Respects safe-area insets. |
| 768 to 1179 px (tablets) | Compact glass rail on the left | Icon with a short label under it, all 9 pages. |
| 1180 px and up (desktops) | Glass sidebar with sections Today, Money, System | Full labels, picks badge. |

Breakpoints are in `src/app/useViewport.ts`. The top bar shows the eyebrow and heavy page title (from the route `handle`), then the safety chips: **Stop betting on** (only when the global stop is on), **Paper mode**, **Demo data**. Each chip is a button with a tooltip in plain words. Then the notifications bell with an unread count.

Landmarks: one `nav` named "Main", one `header`, one `main#main`. A "Skip to content" link appears on first Tab. On phones the navbar comes last in the DOM (it is fixed to the bottom of the window), so Tab goes skip link, top bar, page, navbar. Navigation names and page titles agree: Results, System health.

When the API cannot be reached the top bar shows a "Mode unknown (offline)" chip in place of the Paper mode and Demo data chips. Counts are never shown as zero on an error screen.

## 7. Components (`src/components/ui/`)

| Component | States and rules |
|---|---|
| `Button` | Variants `accept` (big, solid orange, check icon, square-ish corners, uppercase), `decline` (big, glass with a 2 px white outline, X icon), `primary`, `secondary`, `ghost`, `danger`. Sizes sm 36, md 44, lg 56 px. `loading` shows a spinner, sets `aria-busy`, keeps focus and blocks clicks. `disabled` is dimmed. Accept and decline differ in fill, outline and icon, not only colour. |
| `StatusChip` | Icon + word, tones positive, negative, warning, info, neutral, accent. |
| `Chip` | Pill label. `glass` (quiet), `accent` (glass tint with an orange rim and icon, never solid orange), `outline`, `danger`. Mono uppercase by default. |
| `Badge` | Count bubble with a spoken label ("3 picks waiting for you"). Hidden at zero. |
| `StatTile` | Label, big value, optional status and hint. Loading shows a skeleton. |
| `Disclosure` | Expander with `aria-expanded` and `aria-controls`. Keeps screens simple; evidence lives inside. |
| `InfoTip` | "?" button (24 px visible, 44 px hit area) that opens a glossary explanation. Escape or a click outside closes it, focus returns to the button. |
| `Tooltip` | Hover, focus or tap opens; Escape closes. Never holds an action. |
| `Toast` / `useToast()` | Status chip + message + optional Undo. Polite live region (errors use `alert`). Pauses while hovered or focused. Undo toasts stay 10 s (DON'T BET, PRD AC-77). |
| `ConfirmDialog` | `alertdialog`, focus trap, focus starts on Cancel, Escape cancels, focus returns to the opener. Title is a question, description says exactly what will happen, confirm label is an explicit verb ("Yes, stop betting"), never "OK". |
| `BottomSheet` | Glass sheet from the bottom, focus trap, Escape and backdrop close. |
| `EmptyState` | Icon, title, what will appear here, optional next step. |
| `ErrorState` | Plain message (from the API client) and a Try again button. |
| `Skeleton` | Shimmer placeholder; labelled when it is the only sign of loading. |
| `SegmentedControl` | Native radios underneath, so arrow keys work. |
| `Switch` | `role="switch"` with the words On and Off inside the track. |
| `Slider` | Native range with `aria-valuetext` and a visible value. |
| `MoneyInput` | Text input with `inputMode="decimal"`. Money stays a string; invalid keystrokes are ignored, a comma becomes a dot. |
| `Select` | Native select, styled. |
| `Field` | Label, hint, error (with icon) and "fruit" (the plain result of a setting, e.g. "The biggest single bet is EUR 10"), all wired with `aria-describedby`. |
| `Tabs` | WAI-ARIA tabs, arrows, Home and End. |
| `Breadcrumbs` | `nav` named Breadcrumb, current page marked. |
| `SearchInput` | Search landmark, Escape clears, clear button. |
| `ProgressDashes` | Segmented dashes, `role="progressbar"` with "3 of 5". |

## 8. Motion

- One easing for entrances: `--ease-out` (exponential). Things start visible and settle, they do not fly in from far away.
- Durations: hover and press 140 ms, popovers 220 ms, sheets and dialogs 380 ms.
- Background presets fade in once. Nothing animates in a loop except the loading spinner and skeleton shimmer.
- `html[data-motion]` is `system`, `reduced` or `full` (Settings, Look and feel). `reduced`, or `system` with the OS asking for reduced motion, sets every duration to 0.01 ms and stops repeating animations.
- Never animate SVG filter parameters or the size of a refracting panel.

## 9. Accessibility rules

- WCAG 2.2 AA contrast: body text at least 4.5:1, large text at least 3:1, on the tint, over the brightest preset.
- Status never by colour alone (icon + word).
- Touch targets at least 44 px, primary navigation 48 px or more.
- Every icon is `aria-hidden`; the word next to it is the name. No icon-only navigation.
- One visible focus ring everywhere: 2 px `--color-focus` with a 3 px offset. Never removed.
- Dialogs and sheets trap focus and return it. Escape always closes the topmost overlay.
- Text selection, caret, scrollbars and placeholder text are themed from the palette.
- Must work at 130% text size and 200% browser zoom without horizontal scroll (Playwright checks pending).
- `forced-colors` mode keeps borders on chips, buttons and dashes.

## 10. Copy rules

- Short sentences. Say what happens, then why. "No bet can be placed until you turn this off."
- Buttons name the action: "Accept bet", "Don't bet", "Yes, stop betting", "Try again". Never "OK" or "Submit".
- Errors say what went wrong and what to do: "Can't reach the server. Check that it is running."
- Numbers come with meaning: "28%, about 1 in 4", "+40% expected return per 1 EUR, an estimate".
- Confidence is never called a chance of winning.
- Demo records always say DEMO. Paper bets are called paper bets.
- No em dashes, en dashes or double hyphens. Use commas, colons, brackets or a new sentence. Write ranges with "to".
