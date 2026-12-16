import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every SVG master in apps/web/brand and every SVG served from apps/web/public must be valid XML.
 * Browsers load a favicon SVG with the strict XML parser, so one double hyphen inside a comment leaves
 * the tab icon blank, while the PNG build (an HTML page) would still look fine.
 */
/** vitest runs from apps/web (as src/lib/audit.test.ts assumes too). */
const root = join(process.cwd(), '/');
const files = ['brand', 'public'].flatMap((dir) =>
  readdirSync(`${root}${dir}`)
    .filter((name) => name.endsWith('.svg'))
    .map((name) => `${dir}/${name}`),
);

describe('brand SVG files', () => {
  it('finds the masters and the served favicon', () => {
    expect(files).toEqual(expect.arrayContaining(['brand/mark.svg', 'brand/favicon.svg', 'public/favicon.svg']));
  });

  it.each(files)('%s parses as SVG without an XML error', (file) => {
    const doc = new DOMParser().parseFromString(readFileSync(`${root}${file}`, 'utf8'), 'image/svg+xml');
    expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
    expect(doc.documentElement.nodeName).toBe('svg');
  });

  it('public/favicon.svg is the brand master, copied by npm run icons', () => {
    expect(readFileSync(`${root}public/favicon.svg`, 'utf8')).toBe(readFileSync(`${root}brand/favicon.svg`, 'utf8'));
  });
});
