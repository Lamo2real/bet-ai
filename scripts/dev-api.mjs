// Starts the Python API for local development (used by `npm run dev`).
//
// Finds the backend virtual environment (backend/.venv) on Windows and POSIX, falls back to a
// `python` on PATH, and runs `python -m betai.api.server` with STAGE=local. That start-up
// migrates the embedded local PostgreSQL and builds the DEMO data. Listens on http://localhost:4000.
//
// Set up the backend once (see backend/README.md):
//   cd backend && python -m venv .venv && .venv/Scripts/python -m pip install -e ".[db,dev]"
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const backend = join(root, 'backend');

const venvPython = [join(backend, '.venv', 'Scripts', 'python.exe'), join(backend, '.venv', 'bin', 'python')].find(existsSync);
const python = venvPython ?? 'python';
if (!venvPython) {
  console.warn('[api] backend/.venv not found, using "python" from PATH. See backend/README.md to create the virtual environment.');
}

const child = spawn(python, ['-m', 'betai.api.server'], {
  cwd: backend,
  stdio: 'inherit',
  env: { STAGE: 'local', SEED_DEMO: 'true', ...process.env },
});

child.on('error', (err) => {
  console.error(`[api] could not start Python (${python}): ${err.message}`);
  process.exit(1);
});
child.on('exit', (code, signal) => process.exit(signal ? 1 : (code ?? 0)));

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => child.kill(sig));
}
