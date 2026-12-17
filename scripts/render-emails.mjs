#!/usr/bin/env node
/**
 * Renders the Cognito email templates (terraform/modules/auth/templates) to PNG, light and dark, with
 * made-up values filled in the way Cognito and Terraform would. For looking at the design, offline.
 *   node scripts/render-emails.mjs <output folder> [web origin]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.argv[2] ?? 'email-previews');
const origin = process.argv[3] ?? 'https://d111111abcdef8.cloudfront.net';
const { chromium } = createRequire(join(root, 'apps/web/package.json'))('@playwright/test');

const dir = join(root, 'terraform/modules/auth/templates');
const fill = (file, extra = {}) =>
  readFileSync(join(dir, file), 'utf8')
    .replaceAll('${app_url}', origin)
    .replaceAll('${valid_days}', '3')
    .replaceAll('{username}', 'nina@example.test')
    .replaceAll('{####}', extra.code ?? 'Qx7!mT4#pL2w');

mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
for (const [name, file, code] of [['invite', 'invite.html.tftpl', 'Qx7!mT4#pL2w'], ['code', 'code.html.tftpl', '482915']]) {
  const html = fill(file, { code });
  writeFileSync(join(out, `email-${name}.html`), html);
  for (const [scheme, width] of [['light', 700], ['dark', 700], ['light', 375]]) {
    const ctx = await browser.newContext({ colorScheme: scheme, viewport: { width, height: 900 }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    await page.setContent(html);
    await page.screenshot({ path: join(out, `email-${name}-${scheme}${width === 375 ? '-phone' : ''}.png`), fullPage: true });
    await ctx.close();
  }
}
await browser.close();
console.log('wrote email previews to', out);
