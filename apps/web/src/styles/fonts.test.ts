/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * The app uses exactly two typefaces: Instrument Serif (display) and Geist (everything else, figures
 * included). These checks stop a third family, or a monospace, from creeping back in.
 */
const SRC = join(process.cwd(), 'src');
const DIST = join(process.cwd(), 'dist');
const ALLOWED_FAMILY = /^(var\(--font-(sans|display|figure)\)|inherit)$/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (name === 'generated' || name === 'node_modules') return [];
    if (statSync(p).isDirectory()) return files(p);
    return /\.(css|ts|tsx)$/.test(name) && !name.endsWith('fonts.test.ts') ? [p] : [];
  });
}

describe('two typefaces', () => {
  const sources = files(SRC).map((p) => ({ path: relative(SRC, p), text: readFileSync(p, 'utf8') }));

  it('no source names a mono face or the old mono token', () => {
    const offenders = sources
      .filter(({ text }) => /Geist Mono|--font-mono|\bmonospace\b|ui-monospace/.test(text))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it('every font-family uses one of the three font tokens (the tokens file and the fallback face aside)', () => {
    const offenders: string[] = [];
    for (const { path, text } of sources) {
      if (!path.endsWith('.css') || path === join('styles', 'tokens.css')) continue;
      // The metric fallback @font-face in global.css names its own family.
      const withoutFaces = text.replace(/@font-face\s*\{[^}]*\}/g, '');
      for (const m of withoutFaces.matchAll(/font-family:\s*([^;}]+)[;}]/g)) {
        const value = m[1]!.trim();
        if (!ALLOWED_FAMILY.test(value)) offenders.push(`${path}: ${value}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it.runIf(existsSync(join(DIST, 'assets')))('the build declares exactly two font families plus the local fallback', () => {
    const css = readdirSync(join(DIST, 'assets'))
      .filter((n) => n.endsWith('.css'))
      .map((n) => readFileSync(join(DIST, 'assets', n), 'utf8'))
      .join('\n');
    const families = new Set(
      [...css.matchAll(/@font-face\s*\{[^}]*?font-family:\s*([^;}]+)/g)].map((m) => m[1]!.trim().replace(/^['"]|['"]$/g, '')),
    );
    expect([...families].sort()).toEqual(['Geist Variable', 'Instrument Serif', 'Instrument Serif Fallback']);
  });
});
