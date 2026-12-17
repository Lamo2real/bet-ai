// After `vite build`: the built CSS declares exactly the two typefaces plus the local metric fallback.
// Fails when the build is missing, so a stale or absent dist never passes quietly.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ASSETS = join(process.cwd(), 'dist', 'assets');
const EXPECTED = ['Geist Variable', 'Instrument Serif', 'Instrument Serif Fallback'];

if (!existsSync(ASSETS)) {
  console.error(`check-font-families: ${ASSETS} is missing. Run vite build first.`);
  process.exit(1);
}
const css = readdirSync(ASSETS)
  .filter((n) => n.endsWith('.css'))
  .map((n) => readFileSync(join(ASSETS, n), 'utf8'))
  .join('\n');
const families = [
  ...new Set([...css.matchAll(/@font-face\s*\{[^}]*?font-family:\s*([^;}]+)/g)].map((m) => m[1].trim().replace(/^['"]|['"]$/g, ''))),
].sort();
const mono = /Geist Mono|monospace/.test(css);

// Every other font-family rule must use a token (var(--font-...)), inherit, or a stack that starts with
// one of the two families. The --font-* tokens themselves must start with one of them too.
const ALLOWED_FIRST = new Set(['Geist Variable', 'Instrument Serif']);
const KEYWORDS = /^(inherit|initial|unset|revert|revert-layer)$/;
const withoutFaces = css.replace(/@font-face\s*\{[^}]*\}/g, '');
const firstFamily = (v) => v.split(',')[0].trim().replace(/^['"]|['"]$/g, '');
const bad = [];
for (const m of withoutFaces.matchAll(/(?<![-\w])font-family:\s*([^;}]+)/g)) {
  const v = m[1].replace(/!important/, '').trim();
  if (KEYWORDS.test(v) || /^var\(--font-[\w-]+\)$/.test(v)) continue;
  if (!ALLOWED_FIRST.has(firstFamily(v))) bad.push(`font-family: ${v}`);
}
for (const m of withoutFaces.matchAll(/--font-[\w-]+:\s*([^;}]+)/g)) {
  const v = m[1].trim();
  if (/^var\(--font-[\w-]+\)$/.test(v)) continue;
  if (!ALLOWED_FIRST.has(firstFamily(v))) bad.push(m[0]);
}
if (bad.length) {
  console.error(`check-font-families: rules outside the two families:\n  ${[...new Set(bad)].join('\n  ')}`);
  process.exit(1);
}
if (JSON.stringify(families) !== JSON.stringify(EXPECTED) || mono) {
  console.error(`check-font-families: expected ${EXPECTED.join(', ')}, found ${families.join(', ')}${mono ? ' and a monospace' : ''}.`);
  process.exit(1);
}
console.log(`check-font-families: ${families.join(', ')}; every font-family rule uses them`);
