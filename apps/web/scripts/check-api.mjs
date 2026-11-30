// Fails when src/api/generated/schema.d.ts differs from a fresh generation of ../../backend/openapi.json.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const committed = join(root, 'src/api/generated/schema.d.ts');
const spec = join(root, '../../backend/openapi.json');
const cli = join(dirname(createRequire(import.meta.url).resolve('openapi-typescript/package.json')), 'bin', 'cli.js');
const dir = mkdtempSync(join(tmpdir(), 'betai-api-'));
const fresh = join(dir, 'schema.d.ts');
try {
  const run = spawnSync(process.execPath, [cli, spec, '-o', fresh], { stdio: 'inherit', cwd: root });
  if (run.status !== 0) {
    console.error('openapi-typescript failed.');
    process.exit(1);
  }
  const norm = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
  if (norm(committed) !== norm(fresh)) {
    console.error('src/api/generated/schema.d.ts is out of date. Run: npm run generate:api -w @bet-ai/web');
    process.exit(1);
  }
  console.log('src/api/generated/schema.d.ts is up to date.');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
