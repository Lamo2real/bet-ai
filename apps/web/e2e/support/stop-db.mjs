// Stops the throwaway PostgreSQL started for the e2e run and deletes its data.
// Used before a run (clean slate) and after it (global teardown). Never touches the
// normal development database in backend/.data.
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { BACKEND_DIR, PG_DIR, findPython } from './env.mjs';

export function stopAndWipeDb() {
  if (!existsSync(PG_DIR)) return;
  const code = 'import sys; from betai.db.local import stop_local_postgres; stop_local_postgres(sys.argv[1])';
  const res = spawnSync(findPython(), ['-c', code, PG_DIR], {
    cwd: BACKEND_DIR,
    stdio: 'ignore',
    env: { ...process.env, STAGE: 'local' },
    timeout: 60_000,
  });
  if (res.error) console.warn(`[e2e] could not stop the test database: ${res.error.message}`);
  for (let i = 0; i < 10; i++) {
    try {
      rmSync(PG_DIR, { recursive: true, force: true });
      return;
    } catch {
      // Windows can hold file locks for a moment after the server stops.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
  }
  console.warn(`[e2e] could not delete ${PG_DIR}`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  stopAndWipeDb();
}
