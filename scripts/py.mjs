// Runs the backend virtual environment's Python from the backend folder, on Windows, macOS and Linux.
//
//   node scripts/py.mjs -m pytest tests/core -q
//   node scripts/py.mjs -m ruff check .
//
// Used by the npm scripts `test:backend` and `lint:backend`. Create the environment first with `npm run setup`.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const backend = join(root, 'backend');
const python = [join(backend, '.venv', 'Scripts', 'python.exe'), join(backend, '.venv', 'bin', 'python')].find(existsSync);

if (!python) {
  console.error('The backend Python environment (backend/.venv) does not exist yet.');
  console.error('Run this once from the repository root:  npm run setup');
  process.exit(1);
}

const run = spawnSync(python, process.argv.slice(2), { cwd: backend, stdio: 'inherit' });
if (run.error) {
  console.error(`Could not start ${python}: ${run.error.message}`);
  process.exit(1);
}
process.exit(run.status ?? 1);
