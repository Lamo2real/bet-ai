import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude: ['cdk.out/**', 'node_modules/**'],
    // Synthesizing CDK stacks is CPU heavy, give each test enough time.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
