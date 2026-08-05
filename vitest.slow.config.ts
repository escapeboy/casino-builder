import { defineConfig } from 'vitest/config';

// Heavy math gates (10^8-10^9 round simulations) live here so `pnpm ci:all`
// stays a fast feedback loop. Gate scripts run this config explicitly.
export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.slow.test.ts'],
    environment: 'node',
    testTimeout: 3_600_000,
    hookTimeout: 3_600_000,
    pool: 'forks',
    fileParallelism: false,
  },
});
