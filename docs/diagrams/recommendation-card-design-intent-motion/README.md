# Recommendation card, design-intent drawing film

An animated version of `../recommendation-card-design-intent.html` (UI-CARD-001, rev A). It runs about 11 s at 1920x1080 and is monochrome and unbranded.

## Files

| File | What it is |
|---|---|
| `index.html` | Self-contained player. Open it in a browser and the film loops. Add `?t=4.6` to show one still frame at that time. |
| `scene.js` | The scene. `render(t)` is a pure function of time, so any frame can be drawn on its own. |
| `base.css` | Stage stylesheet: the template's `base.css` plus `.solid`, `.outl` and `.tint`. |
| `frame-*.png` | Key frames at film time 0.0, 1.2, 2.4, 3.3, 4.6, 5.9, 6.6, 8.0 and 10.0 s. |

`index.html` is built from `scene.js` and `base.css`. If you edit either one, rebuild `index.html` too (paste both into the headless `player.html`).

## Beats (film time)

1. **0 to 2.0 s:** close-up on the header row. The outline draws, then the eyebrow slot, the kickoff chip, the lead, the title and the certainty chip, then the first dimensions.
2. **2.0 to 3.6 s:** pull back to the plan view while the rest of the card draws (headline, market, meters, confidence, meta, disclosure rows, footer actions, dimension chains, notes and detail circles).
3. **3.6 to 6.1 s:** the layers lift into the exploded view: canvas, glass refraction layer, tinted container, inset meter tracks, then slots and controls. Leaders and labels draw after them.
4. **6.1 to 7.8 s:** pull back to the full sheet. Notes, tables, shadow envelope and details D, E, C and the radius details each draw in.
5. **7.8 to 11 s:** hold, with a very slow push-in.

## Rendering the MP4 later

ffmpeg is not installed on this machine. To render the MP4:

1. Install ffmpeg and make sure it is on your `PATH` (Windows: `winget install ffmpeg`).
2. Use the headless renderer from the `dimensional-drawing-motion` skill (`adapters/headless/render.mjs`). It needs the `playwright` package: run `npm install` in that folder, or run the script from a folder where `playwright` resolves (this repo's root `node_modules` already has it).
3. From this folder, run:

```bash
node <skill>/adapters/headless/render.mjs \
  --scene scene.js \
  --css   base.css \
  --out   recommendation-card-design-intent.mp4 \
  --duration 11 --fps 60
```

Use `--fps 30` for a faster render. To check one frame without ffmpeg, add `--still 6.6 --out frame.png`.

The scene's internal clock runs at 0.85 of film time (`t = t / 0.85` in `render`). To speed up or slow down the whole film, change that one factor and the `--duration` value together.
