// Builds the favicon and app icons in apps/web/public from the SVG masters in apps/web/brand.
//
//   node scripts/build-icons.mjs        (from apps/web, or: npm run icons -w @bet-ai/web)
//
// Rasterises with the Playwright Chromium the e2e suite already uses (npx playwright install chromium
// once), so there is no image library to add. The output is committed; run this again after a change
// to a master. See docs/DESIGN_SYSTEM.md, Brand mark.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('..', import.meta.url));
const brand = (name) => `${root}brand/${name}`;
const out = (name) => `${root}public/${name}`;

/** [master, size, output]. Sizes are what browsers, the manifest and Apple ask for. */
const PNGS = [
  ['favicon.svg', 16, null],
  ['favicon.svg', 32, 'favicon-32.png'],
  ['favicon.svg', 48, null],
  ['app-icon-maskable.svg', 180, 'apple-touch-icon.png'],
  ['app-icon.svg', 192, 'icons/icon-192.png'],
  ['app-icon.svg', 512, 'icons/icon-512.png'],
  ['app-icon-maskable.svg', 192, 'icons/icon-maskable-192.png'],
  ['app-icon-maskable.svg', 512, 'icons/icon-maskable-512.png'],
  ['app-icon-monochrome.svg', 512, 'icons/icon-monochrome-512.png'],
];
/** Sizes packed into favicon.ico (each one a PNG inside the ICO, supported everywhere since Vista). */
const ICO_SIZES = [16, 32, 48];

/** An ICO file that holds PNG images: 6 byte header, a 16 byte entry per image, then the PNG data. */
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // 1 = icon
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size, png }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt8(0, 2); // no palette
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4); // colour planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const rendered = new Map();
  for (const [master, size, file] of PNGS) {
    const svg = readFileSync(brand(master), 'utf8').replace(/width="\d+" height="\d+"/, `width="${size}" height="${size}"`);
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block}</style>${svg}`);
    const png = await page.locator('svg').screenshot({ omitBackground: true, type: 'png' });
    rendered.set(`${master}@${size}`, png);
    if (file) {
      mkdirSync(out(file).replace(/\/[^/]+$/, ''), { recursive: true });
      writeFileSync(out(file), png);
      console.log(`wrote public/${file} (${size} px, ${png.length} bytes)`);
    }
  }
  const icoFile = ico(ICO_SIZES.map((size) => ({ size, png: rendered.get(`favicon.svg@${size}`) })));
  writeFileSync(out('favicon.ico'), icoFile);
  console.log(`wrote public/favicon.ico (${ICO_SIZES.join(', ')} px, ${icoFile.length} bytes)`);
  copyFileSync(brand('favicon.svg'), out('favicon.svg'));
  console.log('wrote public/favicon.svg');
} finally {
  await browser.close();
}
