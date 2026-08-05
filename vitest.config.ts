import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    // Heavy simulations live in vitest.slow.config.ts and are run by their gates.
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.slow.test.ts'],
    environment: 'node',
    reporters: process.env.CI === 'true' ? ['dot'] : ['default'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
