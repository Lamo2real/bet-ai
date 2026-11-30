import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // PGlite starts a WebAssembly PostgreSQL per test file; give it time on slow machines.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
