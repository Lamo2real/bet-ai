// Starts the real Python API for the e2e run: STAGE=local, a brand-new throwaway PostgreSQL
// data directory, DEMO seed, dedicated port. The Playwright `webServer` runs this file.
import { spawn } from 'node:child_process';
import { API_PORT, BACKEND_DIR, PG_DIR, findPython } from './env.mjs';
import { stopAndWipeDb } from './stop-db.mjs';

stopAndWipeDb();

const child = spawn(findPython(), ['-m', 'betai.api.server'], {
  cwd: BACKEND_DIR,
  stdio: 'inherit',
  env: {
    ...process.env,
    STAGE: 'local',
    AUTH_MODE: 'dev',
    SEED_DEMO: 'true',
    HOST: '127.0.0.1',
    PORT: String(API_PORT),
    BETAI_LOCAL_PG_DIR: PG_DIR,
    DATABASE_URL: '',
    // The AI analyst never calls a real model in e2e: the specs mock its answers in the browser.
    AI_MODE: 'off',
  },
});

child.on('error', (err) => {
  console.error(`[e2e-api] could not start Python: ${err.message}`);
  process.exit(1);
});
child.on('exit', (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
