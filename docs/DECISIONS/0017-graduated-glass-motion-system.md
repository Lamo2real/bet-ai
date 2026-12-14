# ADR 0017: Graduated glass motion system

- Status: Accepted
- Date: 2026-12-14
- Extends: [ADR 0008](0008-liquid-glass-refraction-rendering.md)

## Context

The liquid glass from ADR 0008 ran its SVG refraction on every glass surface, including the 20 repeated pick cards of `/picks`. Measured at 4x CPU throttle on a 390 x 844 phone, that cost 14 to 43 dropped frames per 1.5 s of scrolling. Motion had grown piece by piece: one easing, durations reused for different jobs, sheets that travelled 105% of their height, a global `animation-iteration-count: 1` hack for reduced motion, and orange glows that pulled attention. A betting tool must stay calm: motion may explain what happened, never urge anyone to bet.

## Decision

- **Refraction on chrome only.** `LiquidGlass` gets `refract` (`always`, `in-view`, `never`). Panels and the navbar default to `always` (sidebar, rail, bottom bar, sheets and dialogs); cards and pills default to `never` (a LITE body with the neutral rim). At most one hero card per screen uses `in-view` (60% visible and the page not scrolling).
- **A budget of four.** A module-level counter grants at most four refracting surfaces at once, by priority (settled overlays, then chrome, then in-view content). Past the cap a surface renders LITE.
- **LITE while moving ("glass settles").** A surface that moves renders blur only; when it is at rest a LITE layer fades out over 120 ms above the refraction layer. The SVG filter never runs during a transform, and refraction itself never animates. A surface that may refract carries two layers (`.lg__refract` under `.lg__lite`) instead of filtering itself, because a filtering parent would hide the page from its layers.
- **Pointer-lit rim.** On fine pointers one throttled document listener lights the rim of the surface under the pointer. It replaces the fixed light angle.
- **One motion system.** Easing tokens (`--ease-out`, `--ease-exit`, `--ease-standard`, `--ease-linear`), durations in 40 ms steps, distances capped at 16 px, exits at 60% of entrances, no spring or overshoot. Shared primitives (`usePresence`, `SlidingIndicator`, `TickScale`, `TimeLeftLine`, `TickFigure`, `useFlip`, `startViewTransition`) and one reduced-motion rule for CSS and WAAPI (`useMotionPreference`). Reduced motion removes loops outright and keeps at most a 120 ms fade.
- **Figures never count.** Changed money, odds and probabilities roll only their changed characters and always land on the exact server string; direction comes from `Decimal.cmp`; screen readers hear only the final string.
- **Accept path is still.** The accept sheet enters as one block, nothing inside it moves after it can be read, ACCEPT BET and DON'T BET never move or scale on press, and the 10 second undo window logic is unchanged (its line only reads the store's deadline).

## Alternatives

- **Keep refraction everywhere and lower the quality.** Smaller maps and fewer passes still cost a filter per card per frame while scrolling.
- **A motion library (Framer Motion and similar).** Adds a runtime dependency for what CSS, the Web Animations API and View Transitions already do, and makes reduced motion a second code path.
- **Animate the refraction strength in.** Animating SVG filter parameters re-runs the filter every frame, the exact cost this decision removes.

## Consequences

- Refraction is now where it frames the work; list cards look calmer and cost far less. ADR 0008's "cards in view" refraction is replaced by the budget and the single `in-view` hero.
- Every overlay goes through `usePresence`, so exits are real and focus returns as the exit starts. Closing overlays are `inert` and `aria-hidden` for their last 140 ms.
- New UI uses the tokens and primitives in `docs/DESIGN_SYSTEM.md` sections 7.1 and 8; a raw duration, easing or `rgb(255 255 255 / x)` literal is a review finding.
- `--weight-heavy`, `--shadow-accent` and `--glass-glow` are retired (`--weight-heavy` survives as an alias until the last area branch merges).
