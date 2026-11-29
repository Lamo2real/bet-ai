# ADR 0008: Liquid-glass rendering with real refraction

- Status: Accepted
- Date: 2026-11-29

## Context

The visual style is "liquid glass": panels that bend the background like real glass, not a flat frosted blur. The UI must stay readable (WCAG 2.2 AA), fast on phones and usable on every browser.

## Decision

- A `LiquidGlass` component generates an edge-lens displacement map sized to each element and applies it through an SVG filter (`feDisplacementMap`, optionally fed by `feTurbulence` for organic texture) referenced from CSS `backdrop-filter: url(#filter)`. A 1 px lit rim and a slight chromatic split at the edges complete the effect.
- **Chromium only for refraction:** `backdrop-filter` with SVG filter URLs works in Chromium-based browsers. Safari and Firefox get a fallback of `backdrop-filter: blur() saturate()` detected by feature test, not user agent.
- **User-selectable intensity:** Settings > Look & Feel > Glass: Full (refraction), Lite (blur only), Off (solid panels). `prefers-reduced-transparency` forces Lite; low frame rate detection can drop to Lite automatically.
- Text always sits on a tinted inner layer so contrast does not depend on the background.

## Alternatives

- **Flat blur only:** simpler, but not the requested look.
- **WebGL or canvas rendering of the whole UI:** heavy, hurts accessibility and battery.
- **Pre-rendered images:** cannot react to the user's own background or scrolling content.

## Consequences

- Distinctive look on Chromium, graceful fallback elsewhere; no functional differences between browsers.
- Filters cost GPU time; sizes are cached and filters are limited to a few large surfaces (navbar, sidebar, sheets, cards in view).
- Playwright checks run in Chromium for refraction and in WebKit and Firefox for the fallback.
- Contrast tests must run for each glass level and built-in backdrop.
