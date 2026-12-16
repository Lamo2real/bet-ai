/// <reference types="vitest/config" />
/// <reference types="node" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const nodeCompat = fileURLToPath(new URL('./src/test/node-compat.cjs', import.meta.url));

// Where the dev server forwards /v1. The Playwright suite points this at its own API port.
const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:4000';

/** Placeholder in the built index.html, replaced by the build id once the bundle is complete. */
const BUILD_ID_PLACEHOLDER = '__BETAI_BUILD_ID__';
/** Id the dev server reports, in index.html and at /version.json. */
const DEV_BUILD_ID = 'dev';

/**
 * The open app polls /version.json and offers "Update now" when the deployed id differs from its
 * own (src/app/update). The running build reads its own id from <meta name="betai-build"> in
 * index.html, which carries the same value as dist/version.json.
 *
 * The id is a hash of the built files themselves (code, CSS, index.html), not the commit: a commit
 * that does not change the web app (backend, Terraform or docs only) keeps the same id, so open
 * tabs are never told about a "new version" that is not new. BETAI_BUILD_ID overrides it.
 * The dev server reports "dev".
 */
function versionFile(): Plugin {
  return {
    name: 'betai-version-file',
    // After Vite's own HTML plugin, so index.html is already in the bundle.
    enforce: 'post',
    configureServer(server) {
      server.middlewares.use('/version.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(`${JSON.stringify({ buildId: DEV_BUILD_ID })}\n`);
      });
    },
    transformIndexHtml(_html, ctx) {
      return [
        {
          tag: 'meta',
          attrs: { name: 'betai-build', content: ctx.server ? DEV_BUILD_ID : BUILD_ID_PLACEHOLDER },
          injectTo: 'head',
        },
      ];
    },
    generateBundle(_options, bundle) {
      let buildId = process.env.BETAI_BUILD_ID;
      if (!buildId) {
        const hash = createHash('sha256');
        for (const name of Object.keys(bundle).sort()) {
          // Source maps only mirror the code, which is hashed already.
          if (name.endsWith('.map') || name === 'version.json') continue;
          const file = bundle[name]!;
          hash.update(`${name}\0`);
          hash.update(file.type === 'chunk' ? file.code : file.source);
          hash.update('\0');
        }
        buildId = hash.digest('hex').slice(0, 16);
      }
      const html = bundle['index.html'];
      if (html?.type !== 'asset' || typeof html.source !== 'string' || !html.source.includes(BUILD_ID_PLACEHOLDER)) {
        this.error('index.html has no build id placeholder');
      }
      html.source = html.source.replace(BUILD_ID_PLACEHOLDER, buildId);
      // The newest release note travels with the build id, so the "new version" card can say what is new.
      const releases = JSON.parse(readFileSync(new URL('./src/whatsnew/releases.json', import.meta.url), 'utf8')) as {
        id: string;
        title: string;
        changes: unknown[];
      }[];
      const latest = releases[0];
      const release = latest ? { id: latest.id, title: latest.title, count: latest.changes.length } : undefined;
      this.emitFile({ type: 'asset', fileName: 'version.json', source: `${JSON.stringify({ buildId, release })}\n` });
    },
  };
}

export default defineConfig({
  plugins: [react(), versionFile()],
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
