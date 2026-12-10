/// <reference types="vitest/config" />
/// <reference types="node" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const nodeCompat = fileURLToPath(new URL('./src/test/node-compat.cjs', import.meta.url));

// Where the dev server forwards /v1. The Playwright suite points this at its own API port.
const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:4000';

/**
 * One id per build, shared by the bundle (__BUILD_ID__) and /version.json. The open app polls
 * /version.json and offers "Update now" when the deployed id differs (src/app/update).
 * BETAI_BUILD_ID wins, then the CI commit, then the local commit, then the build time.
 */
function resolveBuildId(): string {
  const fromEnv = process.env.BETAI_BUILD_ID ?? process.env.GITHUB_SHA?.slice(0, 12);
  if (fromEnv) return fromEnv;
  try {
    return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return `local-${Date.now()}`;
  }
}

const buildId = resolveBuildId();
const versionJson = `${JSON.stringify({ buildId })}\n`;

/** Writes dist/version.json at build time and serves the same file in dev. */
function versionFile(): Plugin {
  return {
    name: 'betai-version-file',
    configureServer(server) {
      server.middlewares.use('/version.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(versionJson);
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: versionJson });
    },
  };
}

export default defineConfig({
  plugins: [react(), versionFile()],
  define: {
    __BUILD_ID__: JSON.stringify(buildId),
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/v1': { target: apiTarget, changeOrigin: true },
    },
  },
  preview: { port: 4173 },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./src/test/setup.ts'],
    // Lets jsdom 31 load on Node 22 versions older than 22.15 (see the file).
    execArgv: ['--require', nodeCompat],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
    restoreMocks: true,
  },
});
