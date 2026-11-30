// Shared constants for the Playwright suite (plain ES module so both the config and the
// helper scripts can import it).
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export const WEB_ROOT = join(here, '..', '..');
export const BACKEND_DIR = join(WEB_ROOT, '..', '..', 'backend');
export const API_PORT = Number(process.env.E2E_API_PORT ?? 4010);
export const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 5199);
export const API_URL = `http://127.0.0.1:${API_PORT}`;
export const WEB_URL = `http://localhost:${WEB_PORT}`;
/** Throwaway PostgreSQL data directory, wiped before every run (git-ignored). */
export const PG_DIR = process.env.E2E_PG_DIR ?? join(WEB_ROOT, 'e2e', '.artifacts', 'pgdata');

export function findPython() {
  const venv = [
    join(BACKEND_DIR, '.venv', 'Scripts', 'python.exe'),
    join(BACKEND_DIR, '.venv', 'bin', 'python'),
  ].find(existsSync);
  return venv ?? 'python';
}
