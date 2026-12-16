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
if (JSON.stringify(families) !== JSON.stringify(EXPECTED) || mono) {
  console.error(`check-font-families: expected ${EXPECTED.join(', ')}, found ${families.join(', ')}${mono ? ' and a monospace' : ''}.`);
  process.exit(1);
}
console.log(`check-font-families: ${families.join(', ')}`);
