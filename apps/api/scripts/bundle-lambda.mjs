/**
 * Bundles the Lambda handlers with esbuild:
 *   dist/lambda/index.mjs      Dashboard API (src/lambda.ts)
 *   dist/lambda/execution.mjs  Bet execution worker placeholder (src/execution.ts)
 * and copies the SQL migrations next to the bundle and next to dist/db for `npm start`.
 *
 * PGlite is local-only and stays external (never loaded on Lambda, where
 * DATABASE_URL is required). The banner gives the ESM bundle a `require` for
 * CommonJS dependencies.
 */
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outdir = path.join(root, 'dist', 'lambda');
const migrations = path.join(root, 'src', 'db', 'migrations');

rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });

await build({
  absWorkingDir: root,
  entryPoints: { index: 'src/lambda.ts', execution: 'src/execution.ts' },
  outdir,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  minify: false,
  legalComments: 'none',
  external: ['@electric-sql/pglite'],
  banner: {
    js: [
      "import { createRequire as __betaiCreateRequire } from 'node:module';",
      'const require = __betaiCreateRequire(import.meta.url);',
    ].join('\n'),
  },
  logLevel: 'warning',
});

if (!existsSync(path.join(migrations, 'meta', '_journal.json'))) {
  throw new Error(`Migrations not found in ${migrations}`);
}
cpSync(migrations, path.join(outdir, 'migrations'), { recursive: true });
cpSync(migrations, path.join(root, 'dist', 'db', 'migrations'), { recursive: true });

console.log('Lambda bundle written to dist/lambda (index.mjs, execution.mjs, migrations/).');
