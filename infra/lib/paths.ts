import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Absolute path of the repository root (infra/lib/../..). */
export const REPO_ROOT = path.resolve(here, '..', '..');

/** Default location of the bundled API Lambda code (built by `npm run build -w @bet-ai/api`). */
export const DEFAULT_API_LAMBDA_DIR = path.join(REPO_ROOT, 'apps', 'api', 'dist', 'lambda');

/** Default location of the built SPA (built by `npm run build -w @bet-ai/web`). */
export const DEFAULT_WEB_DIST_DIR = path.join(REPO_ROOT, 'apps', 'web', 'dist');

/** True when `dir` exists and contains a handler module named `<moduleName>.js|.mjs|.cjs`. */
export function hasHandlerModule(dir: string, moduleName: string): boolean {
  return ['.js', '.mjs', '.cjs'].some((ext) => existsSync(path.join(dir, `${moduleName}${ext}`)));
}

export function hasIndexHtml(dir: string): boolean {
  return existsSync(path.join(dir, 'index.html'));
}
